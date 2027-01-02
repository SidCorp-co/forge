//! `forge-runner judge-check`: each held test profile's actors signed in by each client, one authenticated request each (ISS-2284 c40).

use std::path::Path;

use clap::Args as ClapArgs;
use serde_json::Value;

use super::session::{self, client_headers, Reach, Session, Target};
use super::{login_into, read, refuse, Choice};
use crate::cmd::api::{get_json, rest_client};
use crate::cmd::Ctx;

#[derive(ClapArgs)]
pub struct Args {
    #[arg(long, help = "The project whose held testing profiles are checked")]
    pub project: String,
    #[arg(
        long,
        default_value = "self",
        help = "The run to read as; `self` is the run declared over this checkout"
    )]
    pub run: String,
    #[arg(
        long,
        help = "The environment to read, for a run over work that has not landed"
    )]
    pub environment: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Proof {
    pub(crate) client: &'static str,
    pub(crate) outcome: Result<String, String>,
}

pub(crate) async fn check_actor(
    answer: &Value,
    dir: &Path,
    profile: &str,
    actor: &str,
    reach: Reach,
) -> Vec<Proof> {
    let fail = |why: String| {
        ["api", "browser"]
            .map(|client| Proof {
                client,
                outcome: Err(why.clone()),
            })
            .into_iter()
            .collect()
    };
    let signed_in = match login_into(answer, dir, profile, actor, reach).await {
        Ok((_, s)) => s,
        Err(why) => return fail(format!("the sign-in was refused: {why}")),
    };
    let Some(route) = answer.pointer("/check/route").and_then(Value::as_str) else {
        return fail(format!(
            "signed in, but profile `{profile}` declares no `check.route`, so no authenticated request \
             proves the session: declare a path answering 2xx only when signed in (PUT \
             /api/projects/<id>/testing-profiles/{profile})"
        ));
    };
    let (method, path) = route.split_once(' ').unwrap_or(("GET", route));
    let url = match session::sign_in_url(
        &Target::Path(path.to_string()),
        session::deployment_of(answer).as_ref(),
    ) {
        Ok(u) => u,
        Err(why) => return fail(format!("the check route {route} names no address: {why}")),
    };
    let mut proofs = Vec::new();
    for (client, browser) in [("api", false), ("browser", true)] {
        let outcome = request(&signed_in, browser, method, &url, reach).await;
        proofs.push(Proof { client, outcome });
    }
    proofs
}

async fn request(
    signed_in: &Session,
    browser: bool,
    method: &str,
    url: &reqwest::Url,
    reach: Reach,
) -> Result<String, String> {
    let shown = format!("{method} {}", url.path());
    let Some(headers) = client_headers(signed_in, browser) else {
        return Ok(format!(
            "{shown} not sent: the session holds no cookie, and the app restores it in the browser \
             from `localStorage` in its own script"
        ));
    };
    let builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(30));
    let http = session::pinned(builder, url, reach)
        .await
        .and_then(|b| b.build().map_err(|e| e.to_string()))
        .map_err(|why| format!("{shown} was not sent: {why}"))?;
    let method = reqwest::Method::from_bytes(method.as_bytes()).unwrap_or(reqwest::Method::GET);
    let mut req = http.request(method, url.clone());
    for (k, v) in headers {
        req = req.header(k, v);
    }
    let status = req
        .send()
        .await
        .map_err(|e| format!("{shown} got no answer ({e})"))?
        .status();
    if status.is_success() {
        Ok(format!("{shown} answered {}", status.as_u16()))
    } else {
        Err(format!(
            "{shown} was refused {} with the session signed in",
            status.as_u16()
        ))
    }
}

fn actors_of(listed: &Value) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for p in listed
        .get("profiles")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(id) = p.get("profileId").and_then(Value::as_str) else {
            continue;
        };
        let actors = p
            .pointer("/document/actors")
            .or_else(|| p.get("actors"))
            .and_then(Value::as_object);
        for name in actors.into_iter().flat_map(|a| a.keys()) {
            out.push((id.to_string(), name.clone()));
        }
    }
    out
}

pub(crate) fn said(rows: &[(String, String, Vec<Proof>)]) -> (String, bool) {
    let mut ok = !rows.is_empty();
    let mut lines = Vec::new();
    for (profile, actor, proofs) in rows {
        for p in proofs {
            let (mark, text) = match &p.outcome {
                Ok(t) => ("pass", t),
                Err(t) => {
                    ok = false;
                    ("FAIL", t)
                }
            };
            lines.push(format!("{mark} {profile}/{actor} {}: {text}", p.client));
        }
    }
    if rows.is_empty() {
        lines.push("no held testing profile names an actor, so nothing was checked".into());
    }
    (lines.join("\n"), ok)
}

pub async fn run(ctx: Ctx, args: Args) -> anyhow::Result<()> {
    let client = match rest_client(&ctx) {
        Ok(Ok(c)) => c,
        Ok(Err(e)) => return refuse(&e.to_string()),
        Err(e) => return refuse(&e.to_string()),
    };
    let listed = match get_json(
        &client,
        &format!("/api/projects/{}/testing-profiles", args.project),
    )
    .await
    {
        Ok(v) => v,
        Err(why) => return refuse(&why),
    };
    let scratch = std::env::temp_dir().join(format!(
        "forge-judge-check-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let mut rows = Vec::new();
    for (profile, actor) in actors_of(&listed) {
        let choice = Choice::Actor(actor.clone());
        let proofs = match read(
            &ctx,
            &profile,
            &args.run,
            &choice,
            args.environment.as_deref(),
        )
        .await
        {
            Ok((answer, _)) => {
                let dir = scratch.join(format!("{profile}-{actor}"));
                check_actor(&answer, &dir, &profile, &actor, session::PUBLIC_ONLY).await
            }
            Err(why) => ["api", "browser"]
                .map(|client| Proof {
                    client,
                    outcome: Err(format!("the secret was not read: {why}")),
                })
                .into_iter()
                .collect(),
        };
        rows.push((profile, actor, proofs));
    }
    let _ = std::fs::remove_dir_all(&scratch);
    let (text, ok) = said(&rows);
    println!("{text}");
    if !ok {
        std::process::exit(1);
    }
    Ok(())
}
