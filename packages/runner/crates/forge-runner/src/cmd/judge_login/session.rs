//! The sign-in `judge-login` makes for the judge, and the session it hands back (ISS-959).
//!
//! The testing secret is read and spent inside this process: it is parsed here, sent once to the
//! sign-in route of the deployment the run judges, and dropped. What leaves is a session — a header
//! line for `curl -H @<file>` and a Playwright storage state — and no file holds the password.
//!
//! The secret is the self-describing form, a JSON object:
//! `{ "kind": "...", "loginRoute": "/api/auth/local", "email": "...", "password": "..." }`, the
//! shape the dev QA secret was re-written in (forge-core-61, 2026-11-04). `kind` says what the
//! secret is for a person reading the vault; judge-login reads no meaning from it and names it only in
//! a refusal.
//! - `password` is required: a secret with none (an API key, a token) is the credential itself and is
//!   refused by name, never written to a file.
//! - The account is named by the field its sign-in route reads: exactly one of `email`, `username`,
//!   `login` or `identifier`, sent under that name. These are not aliases of one key: each is the
//!   request field itself (forge's `/api/auth/local` reads `email`; other products read `username` or
//!   `login`, and a Strapi sign-in such as SidDesk's reads `identifier`), so
//!   the secret says which field to send. `account` or `user` names no field and is refused.
//! - The route is `loginRoute`, the one key a real secret uses (no alias is read):
//!   `[POST ]<https URL | /path>`, a POST where no method is given. A
//!   path is sent to the origin of the judged deployment that answers it (core's `deployment`, the
//!   environment's `url`, `services` and `routes`, ISS-470); a secret naming no route is refused, as
//!   the testing profile declares no sign-in route and none is guessed.
//! - `storage` and `storageKey`, optional: the `localStorage` the web app restores its session from,
//!   each value read from the sign-in's answer (ISS-1145), and `storageOrigin`, the origin they are
//!   written for; without it, an absolute route's origin, else the deployment's (ISS-1146,
//!   `session/storage.rs`).
//!   Without it, `loginUrl`'s path. `signInOrigin` else the environment's origin is the Origin.
//! - `loginBody` and `tokenPath`, optional, for a sign-in that is no `{<account field>, password}`
//!   POST (ISS-1141, epod's GraphQL mutation): `loginBody` is the JSON object sent as the body, each
//!   string leaf that is exactly `$account` or `$password` replaced (a `$email` inside a string is
//!   left alone); `tokenPath` is the JSON pointer the token is read at in place of `TOKEN_PATHS`.
//!   A 2xx answer carrying a GraphQL `errors` array signs nobody in, and its text is never read.
//!
//! The answer's token (`token`, `accessToken`, `access_token` or `jwt`, at the top or under `data`:
//! `TOKEN_PATHS`) becomes an `Authorization: Bearer` line;
//! with none, the cookies the sign-in set become a `Cookie:` line. A redirect is never followed, so
//! the password goes to the one origin named and nowhere else.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};

use reqwest::Url;
use runner_transport::rollover::{self, ROLLOVER};
use serde_json::{json, Map, Value};

mod described;
mod egress;
mod origin;
mod storage;
use described::{
    bearer_of, login_body_refusal, sign_in_body, sign_in_origin_refusal, token_path_refusal,
    GRAPHQL_SET, SIGN_IN_KEYS,
};
pub(crate) use egress::{Reach, PUBLIC_ONLY};
use origin::{origin_hint, sent_origin, SentOrigin};
pub(crate) use storage::state_says;

/// The fields an account may be named by: each is also the field the sign-in route reads. Core's
/// write-time check reads the same list (`project-config/actor-sign-in.ts`: `ACCOUNT_FIELDS`), and
/// its test fails when the two differ.
const ACCOUNT_FIELDS: [&str; 4] = ["email", "username", "login", "identifier"];
/// The key that settles which account field a secret naming two signs in with (FB-1680). Core's
/// write-time check reads the same key (`project-config/actor-sign-in.ts`: `ACCOUNT_FIELD_KEY`).
const ACCOUNT_FIELD_KEY: &str = "accountField";
/// The list as a refusal names it.
const FIELDS_SAID: &str = "`email`, `username`, `login` or `identifier`";
/// The keys a sign-in route may be named by.
const ROUTE_KEYS: [&str; 1] = ["loginRoute"];
/// Where a sign-in's answer may carry its bearer token, as JSON pointers: `token`, `accessToken`,
/// `access_token` or `jwt`, at the top or under `data` (Strapi and SidDesk answer `jwt`, SidDesk
/// under `data`; ISS-1094). Core's write-time check reads the same list
/// (`integrations/deploy/sign-in-probe.ts`: `TOKEN_PATHS`), held equal by its test.
const TOKEN_PATHS: [&str; 8] = [
    "/token",
    "/accessToken",
    "/access_token",
    "/jwt",
    "/data/token",
    "/data/accessToken",
    "/data/access_token",
    "/data/jwt",
];

/// What the secret says about signing in. Its `Debug` never shows the account, the password or
/// the body it sends.
pub(crate) struct Secret {
    field: &'static str,
    account: String,
    password: String,
    route: Target,
    storage: Vec<storage::Entry>,
    storage_origin: Option<String>,
    body: Option<Value>,
    token_path: Option<String>,
    sign_in_origin: Option<String>,
    from_login_url: bool,
}

impl Secret {
    /// Where the secret says to sign in.
    pub(crate) fn route(&self) -> &Target {
        &self.route
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Secret")
            .field("field", &self.field)
            .field("route", &self.route)
            .finish_non_exhaustive()
    }
}

/// Where the secret says to sign in.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Target {
    Url(Url),
    Path(String),
}

/// The origins of the deployment the run judges, as core answered them beside the secret.
#[derive(Debug, Default)]
pub(crate) struct Deployment {
    environment: String,
    url: Option<String>,
    services: BTreeMap<String, String>,
    routes: Option<BTreeMap<String, Vec<String>>>,
}

/// One cookie as Playwright's storage state holds it.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Cookie {
    name: String,
    value: String,
    domain: String,
    path: String,
    expires: i64,
    http_only: bool,
    secure: bool,
    same_site: &'static str,
}

/// What a sign-in handed back. Its `Debug` never shows a token or a cookie's value.
pub(crate) struct Session {
    pub(crate) at: Url,
    bearer: Option<String>,
    cookies: Vec<Cookie>,
    local_storage: Vec<(String, String)>,
    origin: String,
    /// The CSRF header a write echoes the profile's cookie in, and that cookie's value (ISS-2293).
    csrf: Option<(String, String)>,
}

impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("at", &self.at.as_str())
            .field("bearer", &self.bearer.is_some())
            .finish_non_exhaustive()
    }
}

/// The two files a session is written to.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct SessionFiles {
    pub(crate) header: PathBuf,
    pub(crate) state: PathBuf,
}

/// A key or kind as a refusal may say it: a short identifier, never a value.
fn shown(s: &str) -> Option<&str> {
    let mut chars = s.chars();
    (s.len() <= 32
        && chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'))
    .then_some(s)
}

fn keys_of(o: &Map<String, Value>) -> String {
    let mut keys: Vec<&str> = o.keys().filter_map(|k| shown(k)).collect();
    keys.sort_unstable();
    if keys.is_empty() {
        "no key judge-login reads".to_string()
    } else {
        format!("keys {}", keys.join(", "))
    }
}

const SHAPE: &str =
    "a JSON object naming `loginRoute` (`<https URL or /path>`), the account by the \
                     field its route reads (`email`, `username`, `login` or `identifier`) and `password`";

/// The one string named by exactly one of `keys`, or the line refusing none or two.
fn one_of<'a>(
    o: &'a Map<String, Value>,
    keys: &[&'static str],
) -> Result<Option<(&'static str, &'a str)>, String> {
    let found: Vec<(&'static str, &str)> = keys
        .iter()
        .filter_map(|k| o.get(*k).and_then(Value::as_str).map(|v| (*k, v.trim())))
        .filter(|(_, v)| !v.is_empty())
        .collect();
    match found.as_slice() {
        [] => Ok(None),
        [one] => Ok(Some(*one)),
        more => Err(format!(
            "the secret names {} at once",
            more.iter()
                .map(|(k, _)| format!("`{k}`"))
                .collect::<Vec<_>>()
                .join(" and ")
        )),
    }
}

/// The account the sign-in sends: the one field the secret names it under, or where it names more,
/// the one its `accountField` settles. Two unsettled are refused naming both, the call that settles
/// it without reading or retyping the value, and who may make it (FB-1680); none is picked in silence.
fn account_of<'a>(
    o: &'a Map<String, Value>,
    place: Option<(&str, &str)>,
) -> Result<Option<(&'static str, &'a str)>, String> {
    if let Some(declared) = o.get(ACCOUNT_FIELD_KEY) {
        let Some(field) = declared
            .as_str()
            .and_then(|d| ACCOUNT_FIELDS.iter().find(|f| **f == d))
        else {
            return Err(format!(
                "the secret's `{ACCOUNT_FIELD_KEY}` names the field the sign-in sends the account under, one of {}",
                ACCOUNT_FIELDS.join(", ")
            ));
        };
        return match o.get(*field).and_then(Value::as_str).map(str::trim) {
            Some(v) if !v.is_empty() => Ok(Some((field, v))),
            _ => Err(format!(
                "the secret's `{ACCOUNT_FIELD_KEY}` is `{field}`, and the secret names no account under it"
            )),
        };
    }
    one_of(o, &ACCOUNT_FIELDS).map_err(|both| {
        let (scope, name) = place.unwrap_or(("<scope>", "<name>"));
        format!(
            "{both}, and nothing says which the sign-in sends. Settle it without reading or retyping the value: PATCH /api/projects/<id>/variables/secrets/{scope}/{name} {{\"set\":{{\"{ACCOUNT_FIELD_KEY}\":\"<the field the sign-in route reads>\"}}}}. {}",
            login_route_who(place.map(|(scope, _)| scope))
        )
    })
}

pub(crate) fn login_route_who(scope: Option<&str>) -> String {
    let admin = "a project admin (project.admin)";
    match scope {
        None => format!(
            "Who makes it: {admin}, or the project's master where the secret's scope is `test`; \
             a run asks its master."
        ),
        Some("test") => {
            format!("Who makes it: the project's master or {admin}; a run asks its master.")
        }
        Some(_) => format!(
            "Who makes it: {admin} alone, since the scope is not `test`; a master or run asks \
             them, never retypes the value."
        ),
    }
}

/// The secret's sign-in, or the line refusing it. A refusal names keys and the kind, never a value.
pub(crate) fn parse_secret(value: &str, place: Option<(&str, &str)>) -> Result<Secret, String> {
    let Ok(Value::Object(o)) = serde_json::from_str::<Value>(value) else {
        return Err(format!(
            "the secret is not the self-describing form judge-login signs in with ({SHAPE}); \
             re-write it in that form. Nothing of its value is said"
        ));
    };
    let kind = o
        .get("kind")
        .and_then(Value::as_str)
        .and_then(shown)
        .map(|k| format!(" (kind `{k}`)"))
        .unwrap_or_default();
    let Some(password) = o
        .get("password")
        .and_then(Value::as_str)
        .filter(|p| !p.is_empty())
    else {
        return Err(format!(
            "the secret{kind} names no `password` (it holds {}), so it is no sign-in: a key or token is \
             the credential itself, and judge-login writes no credential to a file",
            keys_of(&o)
        ));
    };
    let Some((field, account)) = account_of(&o, place)? else {
        let vague = ["account", "user"].into_iter().find(|k| o.contains_key(*k));
        return Err(match vague {
            Some(k) => format!(
                "the secret{kind} names its account as `{k}`, which is no field a sign-in route \
                 reads; name it by the field its route reads: {FIELDS_SAID}"
            ),
            None => format!(
                "the secret{kind} names no account (it holds {}); name it by the field its sign-in \
                 route reads: {FIELDS_SAID}",
                keys_of(&o)
            ),
        });
    };
    let (route, from_login_url) = match one_of(&o, &ROUTE_KEYS)? {
        Some((_, route)) => (Some(target(route)?), false),
        None => (login_url_path(&o), true),
    };
    let Some(route) = route else {
        let (scope, name) = place.unwrap_or(("<scope>", "<name>"));
        let door = format!("PATCH /api/projects/<id>/variables/secrets/{scope}/{name}");
        return Err(format!(
            "the secret{kind} names no sign-in route (it holds {}), and a testing profile declares \
             none, so where to sign in is not known and nothing is guessed; add `loginRoute` \
             without retyping the value: {door} \
             {{\"set\":{{\"loginRoute\":\"<https URL or /path>\"}}}}; a sign-in that is no \
             `{{<account field>, password}}` POST also sets `loginBody` and `tokenPath`, a GraphQL \
             one as {door} {GRAPHQL_SET}. {}",
            keys_of(&o),
            login_route_who(place.map(|(scope, _)| scope))
        ));
    };
    for (key, refusal) in SIGN_IN_KEYS.iter().zip([
        login_body_refusal as fn(&Value) -> Option<String>,
        token_path_refusal,
        sign_in_origin_refusal,
    ]) {
        if let Some(why) = o.get(*key).and_then(refusal) {
            return Err(format!("the secret{kind}'s {why}"));
        }
    }
    let storage = storage::entries_of(&o).map_err(|why| format!("the secret{kind}'s {why}"))?;
    let storage_origin =
        storage::origin_named(&o).map_err(|why| format!("the secret{kind}'s {why}"))?;
    Ok(Secret {
        field,
        account: account.to_string(),
        password: password.to_string(),
        route,
        from_login_url,
        storage,
        storage_origin,
        body: o.get(SIGN_IN_KEYS[0]).cloned(),
        token_path: o
            .get(SIGN_IN_KEYS[1])
            .and_then(Value::as_str)
            .map(str::to_string),
        sign_in_origin: o
            .get(SIGN_IN_KEYS[2])
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}

fn login_url_path(o: &Map<String, Value>) -> Option<Target> {
    let raw = o.get("loginUrl").and_then(Value::as_str)?.trim();
    let path = if raw.starts_with('/') {
        raw.to_string()
    } else {
        Url::parse(raw).ok()?.path().to_string()
    };
    (path.len() > 1 && !path.starts_with("//")).then_some(Target::Path(path))
}

/// A URL a password may be sent to: https with no user part; `egress` decides which addresses it dials.
fn sendable(url: Url, said: &str) -> Result<Url, String> {
    let loopback = matches!(
        url.host_str(),
        Some("127.0.0.1" | "localhost" | "[::1]" | "::1")
    );
    if !(url.scheme() == "https" || (url.scheme() == "http" && loopback)) {
        return Err(format!(
            "{said} is `{}://`, and a password is sent over https only",
            url.scheme()
        ));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(format!(
            "{said} carries a user part; name the account in its own field"
        ));
    }
    Ok(url)
}

/// The route a secret names: `[POST ]<https URL | /path>`. Another method is refused.
pub(crate) fn target(route: &str) -> Result<Target, String> {
    let rest = match route.split_once(' ') {
        Some((method, rest)) if method.chars().all(|c| c.is_ascii_uppercase()) => {
            if method != "POST" {
                return Err(format!(
                    "the secret's sign-in route is a `{method}`; judge-login signs in with a POST"
                ));
            }
            rest.trim()
        }
        _ => route,
    };
    if rest.starts_with('/') {
        return Ok(Target::Path(rest.to_string()));
    }
    let url = Url::parse(rest)
        .map_err(|_| "the secret's sign-in route is neither a URL nor a `/path`".to_string())?;
    sendable(url, "the secret's sign-in route").map(Target::Url)
}

/// The deployment core answered beside the secret, or none where it answered none.
pub(crate) fn deployment_of(answer: &Value) -> Option<Deployment> {
    let d = answer.get("deployment")?.as_object()?;
    let strings = |v: Option<&Value>| -> BTreeMap<String, String> {
        v.and_then(Value::as_object)
            .map(|o| {
                o.iter()
                    .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                    .collect()
            })
            .unwrap_or_default()
    };
    let routes = d.get("routes").and_then(Value::as_object).map(|o| {
        o.iter()
            .map(|(k, v)| {
                let prefixes = v
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                (k.clone(), prefixes)
            })
            .collect()
    });
    Some(Deployment {
        environment: d
            .get("environment")
            .and_then(Value::as_str)
            .unwrap_or("?")
            .to_string(),
        url: d.get("url").and_then(Value::as_str).map(str::to_string),
        services: strings(d.get("services")),
        routes,
    })
}

/// Whether `prefix` claims `path`, as core's `serviceRouting` reads it (`criterion-probes.ts`).
fn claims(prefix: &str, path: &str) -> bool {
    let bare = path.split(['?', '#']).next().unwrap_or(path);
    match prefix.strip_suffix('/') {
        Some(trimmed) => bare.starts_with(prefix) || bare == trimmed,
        None => bare == prefix || bare.starts_with(&format!("{prefix}/")),
    }
}

/// The URL to sign in at: the secret's own, or its path on the origin of the judged deployment
/// that answers it — the service whose longest `routes` prefix claims it, else the `url`.
pub(crate) fn sign_in_url(target: &Target, deployment: Option<&Deployment>) -> Result<Url, String> {
    let path = match target {
        Target::Url(u) => return Ok(u.clone()),
        Target::Path(p) => p,
    };
    let Some(d) = deployment else {
        return Err(format!(
            "the secret names the sign-in path `{path}`, and core answered no deployment for the \
             environment this run judges, so which origin answers it is not known"
        ));
    };
    let env = format!("environment `{}`", d.environment);
    let origin = if d.services.is_empty() {
        d.url.clone()
    } else {
        let Some(routes) = &d.routes else {
            return Err(format!(
                "{env} declares services and no `routes`, so which origin answers `{path}` is not known"
            ));
        };
        let owner = routes
            .iter()
            .flat_map(|(s, ps)| ps.iter().map(move |p| (s, p)))
            .filter(|(_, p)| claims(p, path))
            .max_by_key(|(_, p)| p.len());
        match owner {
            Some((service, _)) => d.services.get(service).cloned(),
            None => d.url.clone(),
        }
    };
    let Some(origin) = origin else {
        return Err(format!("{env} declares no origin that answers `{path}`"));
    };
    let base = Url::parse(&origin).map_err(|_| format!("{env}'s origin is no URL"))?;
    let url = base
        .join(path)
        .map_err(|_| format!("`{path}` does not join {env}'s origin"))?;
    sendable(url, &format!("{env}'s origin"))
}

/// One `Set-Cookie` as a storage-state cookie; none where it deletes the cookie (`Max-Age<=0`).
/// A cookie with no `Max-Age` is a session cookie (`expires: -1`); `Expires` alone is not read.
pub(crate) fn parse_set_cookie(header: &str, host: &str, now: i64) -> Option<Cookie> {
    let mut parts = header.split(';');
    let (name, value) = parts.next()?.split_once('=')?;
    let mut cookie = Cookie {
        name: name.trim().to_string(),
        value: value.trim().trim_matches('"').to_string(),
        domain: host.to_string(),
        path: "/".to_string(),
        expires: -1,
        http_only: false,
        secure: false,
        same_site: "Lax",
    };
    if cookie.name.is_empty() {
        return None;
    }
    for attr in parts {
        let (k, v) = attr.split_once('=').unwrap_or((attr, ""));
        let v = v.trim();
        match k.trim().to_ascii_lowercase().as_str() {
            "domain" if !v.is_empty() => {
                cookie.domain = format!(".{}", v.trim_start_matches('.').to_ascii_lowercase());
            }
            "path" if v.starts_with('/') => cookie.path = v.to_string(),
            "max-age" => match v.parse::<i64>() {
                Ok(age) if age <= 0 => return None,
                Ok(age) => cookie.expires = now + age,
                Err(_) => {}
            },
            "httponly" => cookie.http_only = true,
            "secure" => cookie.secure = true,
            "samesite" => {
                cookie.same_site = match v.to_ascii_lowercase().as_str() {
                    "strict" => "Strict",
                    "none" => "None",
                    _ => "Lax",
                }
            }
            _ => {}
        }
    }
    Some(cookie)
}

/// Sign in at `url` with `secret`, following no redirect. The refusal names the status and the
/// code the route answered, never the body, the account or the password.
pub(crate) async fn sign_in(
    secret: &Secret,
    url: &Url,
    deployment: Option<&Deployment>,
    reach: Reach,
) -> Result<Session, String> {
    let answered = sign_in_at(secret, url, deployment, reach).await;
    if !secret.from_login_url {
        return answered;
    }
    answered.map_err(|why| {
        format!(
            "{why}. The route is the path of the secret's `loginUrl`, as it names no `loginRoute`; \
             where the sign-in is another route, set it without reading or retyping the value: \
             PATCH /api/projects/<id>/secrets/<scope>/<name> {{\"set\":{{\"loginRoute\":\"</path>\"}}}}"
        )
    })
}

async fn sign_in_at(
    secret: &Secret,
    url: &Url,
    deployment: Option<&Deployment>,
    reach: Reach,
) -> Result<Session, String> {
    let shown_at = format!("{}{}", url.origin().ascii_serialization(), url.path());
    let builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(30));
    let http = egress::pinned(builder, url, reach)
        .await
        .map_err(|why| format!("the sign-in at {shown_at} was not sent: {why}"))?
        .build()
        .map_err(|e| format!("no HTTP client could be built ({e})"))?;
    let body = sign_in_body(secret);
    // forge-dev is judged at the deployment a rollover answers 503 for, like core (ISS-1022).
    let mut request = http.post(url.clone()).json(&body);
    let sent = sent_origin(secret, deployment);
    if let SentOrigin::Secret(o) | SentOrigin::Environment(o) = &sent {
        request = request.header("origin", o);
    }
    let resp = rollover::send_builder(request, ROLLOVER)
        .await
        .map_err(|e| {
            format!(
                "the sign-in at {shown_at} could not be reached ({})",
                e.without_url()
            )
        })?;
    let status = resp.status();
    if status.is_redirection() {
        return Err(format!(
            "the sign-in at {shown_at} answered {status}, a redirect, and judge-login sends a \
             password to no second origin; name the route it redirects to"
        ));
    }
    let host = url.host_str().unwrap_or_default().to_string();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or_default();
    let cookies: Vec<Cookie> = resp
        .headers()
        .get_all("set-cookie")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .filter_map(|v| parse_set_cookie(v, &host, now))
        .collect();
    let answer: Value = resp.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let code = answer
            .get("code")
            .or_else(|| answer.pointer("/error/code"))
            .and_then(Value::as_str)
            .and_then(shown)
            .map(|c| format!(" {c}"))
            .unwrap_or_default();
        let hint = origin_hint(status, &code, &sent);
        return Err(format!(
            "the sign-in at {shown_at} was refused: {status}{code}; nothing was written{hint}"
        ));
    }
    let bearer = bearer_of(&answer, secret.token_path.as_deref(), &shown_at, status)?;
    if bearer.is_none() && cookies.is_empty() {
        return Err(format!(
            "the sign-in at {shown_at} answered {status} with no token (`token`, `accessToken`, \
             `access_token` or `jwt`, at the top or under `data`) and set no cookie, so there is \
             no session to hand over"
        ));
    }
    let local_storage = storage::values_of(
        &secret.storage,
        &answer,
        bearer.as_deref(),
        &shown_at,
        status,
    )?;
    let origin = storage::origin_for(
        secret.storage_origin.as_deref(),
        &secret.route,
        deployment,
        url,
    );
    Ok(Session {
        at: url.clone(),
        bearer,
        cookies,
        local_storage,
        origin,
        csrf: None,
    })
}

/// The CSRF pair a testing profile declares (`csrf: { cookie, header }`, ISS-2293), as core's read
/// carries it; none where the profile declares none.
pub(crate) fn csrf_of(answer: &Value) -> Option<(&str, &str)> {
    let c = answer.get("csrf")?;
    Some((c.get("cookie")?.as_str()?, c.get("header")?.as_str()?))
}

/// Echo the declared CSRF cookie in its header on every request the session's files make, or refuse
/// naming the cookie the sign-in did not set. Nothing of a value is said.
pub(crate) fn with_csrf(
    session: &mut Session,
    declared: Option<(&str, &str)>,
) -> Result<(), String> {
    let Some((cookie, header)) = declared else {
        return Ok(());
    };
    let Some(set) = session.cookies.iter().find(|c| c.name == cookie) else {
        return Err(format!(
            "the testing profile declares CSRF cookie `{cookie}` echoed in `{header}`, and the \
             sign-in set no cookie of that name, so no protected write could pass; the profile's \
             `csrf.cookie` names the cookie the app's sign-in sets"
        ));
    };
    session.csrf = Some((header.to_string(), set.value.clone()));
    Ok(())
}

/// The CSRF header line a write sends, where the profile declares one (ISS-2293).
pub(crate) fn csrf_line(session: &Session) -> Option<String> {
    session.csrf.as_ref().map(|(h, v)| format!("{h}: {v}"))
}

/// The header lines `curl -H @<file>` sends: the session's credential, and where the profile
/// declares CSRF, every cookie and the header echoing the CSRF cookie (ISS-2293).
pub(crate) fn header_file(session: &Session) -> String {
    let mut lines = header_line(session);
    if let Some((header, value)) = &session.csrf {
        if session.bearer.is_some() {
            let (_, cookie) = parts_of(session);
            lines.push_str(&format!("Cookie: {}\n", cookie.unwrap_or_default()));
        }
        lines.push_str(&format!("{header}: {value}\n"));
    }
    lines
}

/// The one header line `curl -H @<file>` sends: the bearer, or else the cookies.
pub(crate) fn header_line(session: &Session) -> String {
    match &session.bearer {
        Some(t) => format!("Authorization: Bearer {t}\n"),
        None => format!(
            "Cookie: {}\n",
            session
                .cookies
                .iter()
                .map(|c| format!("{}={}", c.name, c.value))
                .collect::<Vec<_>>()
                .join("; ")
        ),
    }
}

pub(crate) fn parts_of(session: &Session) -> (Option<String>, Option<String>) {
    let cookie = (!session.cookies.is_empty()).then(|| {
        session
            .cookies
            .iter()
            .map(|c| format!("{}={}", c.name, c.value))
            .collect::<Vec<_>>()
            .join("; ")
    });
    (session.bearer.clone(), cookie)
}

pub(crate) fn values_of(session: &Session) -> Vec<String> {
    let (token, cookie) = parts_of(session);
    token
        .into_iter()
        .chain(cookie)
        .chain(session.cookies.iter().map(|c| c.value.clone()))
        .chain(session.local_storage.iter().map(|(_, v)| v.clone()))
        .collect()
}

/// The session as Playwright's `storageState`: `{ cookies, origins }`.
pub(crate) fn storage_state(session: &Session) -> Value {
    let cookies: Vec<Value> = session
        .cookies
        .iter()
        .map(|c| {
            json!({
                "name": c.name,
                "value": c.value,
                "domain": c.domain,
                "path": c.path,
                "expires": c.expires,
                "httpOnly": c.http_only,
                "secure": c.secure,
                "sameSite": c.same_site,
            })
        })
        .collect();
    let items: Vec<Value> = session
        .local_storage
        .iter()
        .map(|(name, value)| json!({ "name": name, "value": value }))
        .collect();
    let origins: Vec<Value> = if items.is_empty() {
        Vec::new()
    } else {
        vec![json!({ "origin": session.origin, "localStorage": items })]
    };
    json!({ "cookies": cookies, "origins": origins })
}

/// Write `body` to `path`, 0600, replacing any earlier copy.
fn write_private(path: &Path, body: &[u8]) -> std::io::Result<()> {
    let _ = std::fs::remove_file(path);
    let mut open = std::fs::OpenOptions::new();
    open.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open.mode(0o600);
    }
    open.open(path)?.write_all(body)
}

/// Write the session into `dir` (0700): `<profile>-actor-<actor>.header` and
/// `<profile>-actor-<actor>.storage-state.json`, each 0600. The login file a judge-login from before
/// ISS-959 left there, `<profile>-actor-<actor>.json`, which held the password, is removed.
pub(crate) fn write_session(
    dir: &Path,
    profile: &str,
    actor: &str,
    session: &Session,
) -> std::io::Result<SessionFiles> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    let stem = format!("{profile}-actor-{actor}");
    let _ = std::fs::remove_file(dir.join(format!("{stem}.json")));
    let files = SessionFiles {
        header: dir.join(format!("{stem}.header")),
        state: dir.join(format!("{stem}.storage-state.json")),
    };
    write_private(&files.header, header_file(session).as_bytes())?;
    let state = serde_json::to_string_pretty(&storage_state(session))?;
    if let Err(e) = write_private(&files.state, format!("{state}\n").as_bytes()) {
        let _ = std::fs::remove_file(&files.header);
        return Err(e);
    }
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn deployment(routes: Option<Value>) -> Deployment {
        deployment_of(&json!({ "deployment": {
            "environment": "dev",
            "url": "https://web.forge.test",
            "services": { "api": "https://api.forge.test", "auth": "https://auth.forge.test" },
            "routes": routes,
        }}))
        .unwrap()
    }

    #[test]
    fn a_path_signs_in_at_the_origin_whose_longest_route_claims_it() {
        let d = deployment(Some(json!({ "api": ["/api"], "auth": ["/api/auth"] })));
        let at = |p: &str| sign_in_url(&Target::Path(p.into()), Some(&d)).map(|u| u.to_string());
        assert_eq!(
            at("/api/auth/local"),
            Ok("https://auth.forge.test/api/auth/local".into())
        );
        assert_eq!(
            at("/api/session"),
            Ok("https://api.forge.test/api/session".into())
        );
        // `/apiary` is no path under `/api`; the environment's own url answers it
        assert_eq!(
            at("/apiary/login"),
            Ok("https://web.forge.test/apiary/login".into())
        );
        // a URL the secret names is its own, whatever the deployment routes
        let own = target("https://login.forge.test/session").unwrap();
        assert_eq!(
            sign_in_url(&own, Some(&d)).unwrap().as_str(),
            "https://login.forge.test/session"
        );
        assert_eq!(
            target("POST /api/auth/local"),
            Ok(Target::Path("/api/auth/local".into()))
        );
        // no method is a POST, to a path or a URL alike; another method is refused
        assert_eq!(
            target("/api/auth/local"),
            Ok(Target::Path("/api/auth/local".into()))
        );
        assert!(matches!(
            target("https://api.forge.test/api/auth/local"),
            Ok(Target::Url(_))
        ));
        assert!(target("PUT /api/auth/local")
            .unwrap_err()
            .contains("is a `PUT`"));
    }

    #[test]
    fn a_cleared_cookie_is_dropped_and_a_kept_one_reads_as_playwright_writes_it() {
        assert!(parse_set_cookie("forge_auth=; Max-Age=0; Path=/", "h", 100).is_none());
        let c = parse_set_cookie(
            "forge_auth=\"v\"; Max-Age=60; Domain=.Forge.test; Path=/x; HttpOnly; Secure; SameSite=None",
            "h",
            100,
        )
        .unwrap();
        assert_eq!(
            (
                c.value.as_str(),
                c.domain.as_str(),
                c.path.as_str(),
                c.expires
            ),
            ("v", ".forge.test", "/x", 160)
        );
        assert!(c.http_only && c.secure && c.same_site == "None");
        // no Max-Age is a session cookie, host-only, at `/`
        let s = parse_set_cookie("a=b", "api.forge.test", 100).unwrap();
        assert_eq!(
            (s.domain.as_str(), s.path.as_str(), s.expires, s.same_site),
            ("api.forge.test", "/", -1, "Lax")
        );
    }

    #[test]
    fn neither_debug_shows_a_value() {
        let secret = parse_secret(
            &json!({ "loginRoute": "/api/auth/local", "email": "e@x.test", "password": "pw-959-secret" })
                .to_string(),
            None,
        )
        .unwrap();
        let shown = format!("{secret:?}");
        assert!(
            !shown.contains("pw-959-secret") && !shown.contains("e@x.test"),
            "{shown}"
        );
    }

    /// FB-1680: two account fields sign in with the one `accountField` declares, never one picked.
    #[test]
    fn an_account_field_settles_two_accounts_and_none_is_picked_without_it() {
        let two = json!({ "loginRoute": "/api/auth/local", "email": "e@x.test",
                          "login": "judge-name", "password": "pw-1680" });
        let refused = parse_secret(&two.to_string(), Some(("test", "growth-admin"))).unwrap_err();
        assert!(
            refused.contains("names `email` and `login` at once"),
            "{refused}"
        );
        assert!(refused.contains("secrets/test/growth-admin"), "{refused}");
        assert!(
            !refused.contains("judge-name") && !refused.contains("pw-1680"),
            "{refused}"
        );
        let mut settled = two.clone();
        settled["accountField"] = "login".into();
        let secret = parse_secret(&settled.to_string(), None).unwrap();
        assert_eq!(
            (secret.field, secret.account.as_str()),
            ("login", "judge-name")
        );
        settled["accountField"] = "phone".into();
        assert!(parse_secret(&settled.to_string(), None)
            .unwrap_err()
            .contains("one of email, username, login, identifier"));
    }
}
