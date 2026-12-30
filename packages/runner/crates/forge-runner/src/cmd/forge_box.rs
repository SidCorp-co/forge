//! `forge-runner box` — Forge Boxes (ISS-1276) from a terminal: the act an agent drives a box with,
//! and the device's own setup, doctor, install and canary for the tools boxes run on.
//!
//! `act` goes through core (`POST /api/boxes/:id/acts`), never to the box directly: core holds the
//! lock no tool has, refusing a write `BOX_HELD_BY_PERSON` while a person holds the box, and
//! records every act. It prints what the driver printed and exits with its exit code.
//!
//! `attach` (ISS-1322, ISS-2284) asks core for a browser box's CDP URL, an android box's adb
//! socket or a desktop box's X display, which core hands only to a credential bound to the box's own device: the device's proxy
//! serves it, where the person's hold binds and every write reaches the act feed. It prints the
//! endpoint alone on stdout.

use std::time::Duration;

use clap::{Args as ClapArgs, Subcommand};
use runner_platform::config::Config;
use runner_transport::api::{build, run as run_api, RequestSpec, Response, SlugSources};
use serde_json::{json, Value};

use super::Ctx;

#[derive(ClapArgs)]
pub struct Args {
    #[command(subcommand)]
    pub cmd: Command,
}

#[derive(Subcommand)]
pub enum Command {
    /// Run one driver command on a box, through core: `forge-runner box act <box> -- snapshot -i`.
    /// While a person holds the box a state-changing command is refused BOX_HELD_BY_PERSON (exit
    /// 6); reads (snapshot, get, is, screenshot, wait) still answer.
    Act {
        /// The box's id.
        #[arg(name = "BOX")]
        box_id: String,
        /// The run acting; defaults to $FORGE_RUN.
        #[arg(long)]
        run: Option<String>,
        /// The driver command (agent-browser, agent-device or agent-desktop, by the box's mode).
        #[arg(last = true, required = true)]
        command: Vec<String>,
    },
    /// Mark a region on a browser box's page before you `screenshot` it (circle, box or arrow, REQ-135
    /// BC-5): `forge-runner box mark <box> --shape circle --selector '.col-3' --label 'cut off'`, or
    /// `--at x,y,w,h` in viewport pixels. `--clear` removes every mark. A drawn overlay on the page,
    /// so the next `box act <box> -- screenshot <file>` carries it; clear it before the next frame.
    Mark {
        /// The box's id.
        #[arg(name = "BOX")]
        box_id: String,
        /// The run acting; defaults to $FORGE_RUN.
        #[arg(long)]
        run: Option<String>,
        /// circle, box or arrow.
        #[arg(long, default_value = "circle")]
        shape: String,
        /// A CSS selector of the element to mark (its first match).
        #[arg(long)]
        selector: Option<String>,
        /// A region in viewport pixels: x,y,w,h.
        #[arg(long)]
        at: Option<String>,
        /// A short label drawn beside the mark (a frame's title in a sequence).
        #[arg(long)]
        label: Option<String>,
        /// A CSS selector whose elements are blurred in the shot (a person's name, phone, email,
        /// amount); repeat it for each. `--clear` takes the blur away with the marks.
        #[arg(long)]
        mask: Vec<String>,
        /// Remove every mark and mask instead of drawing one.
        #[arg(long)]
        clear: bool,
    },
    /// For an agent on the box's device: print a browser box's CDP URL for Playwright
    /// (`connectOverCDP`) or chrome-devtools-mcp (`--browserUrl`), an android box's adb socket
    /// (`ADB_SERVER_SOCKET`) or a desktop box's X display (`DISPLAY`). Elsewhere it is refused
    /// BOX_ATTACH_REMOTE; an ios box BOX_ATTACH_UNAVAILABLE.
    Attach {
        /// The box's id.
        #[arg(name = "BOX")]
        box_id: String,
        /// The run attaching; defaults to $FORGE_RUN.
        #[arg(long)]
        run: Option<String>,
    },
    /// The modes this device serves, what each lacks and the command that fixes it.
    Doctor,
    /// Install this user's box tools (pinned npm tools, base AVD and snapshot), adopting what
    /// stands, and list the root parts for `forge-runner setup`.
    Setup,
    /// Install a pinned tool's version beside the pinned one; the pin moves only on a canary.
    Install { tool: String, version: String },
    /// Open a throwaway box on a tool's candidate version; a pass moves the pin in config.toml.
    Canary {
        tool: String,
        version: String,
        /// Report only: leave the pin where it is.
        #[arg(long)]
        dry_run: bool,
    },
}

pub async fn run(ctx: Ctx, args: Args) -> anyhow::Result<()> {
    match args.cmd {
        Command::Act {
            box_id,
            run,
            command,
        } => act(&ctx, &box_id, run, command).await,
        Command::Mark {
            box_id,
            run,
            shape,
            selector,
            at,
            label,
            mask,
            clear,
        } => {
            let script = mark_script(
                &shape,
                selector.as_deref(),
                at.as_deref(),
                label.as_deref(),
                &mask,
                clear,
            )?;
            act(&ctx, &box_id, run, vec!["eval".into(), script]).await
        }
        Command::Attach { box_id, run } => attach(&ctx, &box_id, run).await,
        Command::Doctor => {
            let cfg = Config::load()?;
            let served = doctor_rows(&cfg);
            anyhow::ensure!(served > 0, "this device serves no box mode");
            Ok(())
        }
        Command::Setup => super::forge_box_setup::user_space(&Config::load()?).await,
        Command::Install { tool, version } => {
            super::forge_box_setup::install(&tool, &version).await
        }
        Command::Canary {
            tool,
            version,
            dry_run,
        } => super::forge_box_setup::canary(&tool, &version, dry_run).await,
    }
}

/// Print each mode as doctor reads it; the count of modes served.
pub fn doctor_rows(cfg: &Config) -> usize {
    let s = &cfg.boxes;
    let data = s.data_dir();
    let env = runner_box::modes::Env::of_host(s, &data);
    println!("Boxes");
    let mut served = 0;
    for m in runner_box::modes::all(&env, s) {
        println!("  {}", mode_line(&m));
        served += usize::from(m.serves);
    }
    served
}

/// One mode's doctor line: served with its pins, or what it lacks and the fix.
pub fn mode_line(m: &runner_box::modes::ModeReport) -> String {
    if m.serves {
        let pins: Vec<String> = m.versions.iter().map(|(k, v)| format!("{k} {v}")).collect();
        format!("[ok]   {:<8} serves ({})", m.mode, pins.join(", "))
    } else {
        let fix = m
            .fix
            .as_deref()
            .map(|f| format!(" — fix: {f}"))
            .unwrap_or_default();
        format!("[--]   {:<8} lacks {}{fix}", m.mode, m.lacks.join(", "))
    }
}

async fn attach(ctx: &Ctx, box_id: &str, run: Option<String>) -> anyhow::Result<()> {
    let client = match super::api::rest_client(ctx)? {
        Ok(c) => c,
        Err(why) => {
            eprintln!("{why}");
            std::process::exit(2);
        }
    };
    let run = run_of(run);
    let body = match &run {
        Some(r) => json!({ "runId": r }),
        None => json!({}),
    };
    let path = format!("boxes/{box_id}/attach");
    let resp = call(
        &client,
        "POST",
        &path,
        Some(body.to_string()),
        run.as_deref(),
    )
    .await?;
    let (url, how) = attach_lines(&answered(&resp))?;
    eprintln!("{how}");
    println!("{url}");
    Ok(())
}

/// The endpoint `attach` answered, and the line saying how to use it: a browser box's CDP URL, an
/// android box's adb server socket or a desktop box's X display (ISS-2284).
fn attach_lines(answer: &Value) -> anyhow::Result<(String, String)> {
    let at = &answer["attach"];
    if let (Some(socket), Some(serial)) = (at["adb"].as_str(), at["serial"].as_str()) {
        let how = format!(
            "adb: ADB_SERVER_SOCKET={socket} adb -s {serial} shell input tap 100 200 (or adb -H 127.0.0.1 -P {}). While a person holds the box, input, am, installs and pushes answer BOX_HELD_BY_PERSON and an open shell is cut; screencap, uiautomator dump and dumpsys still answer.",
            socket.rsplit(':').next().unwrap_or_default()
        );
        return Ok((socket.to_string(), how));
    }
    if let Some(display) = at["display"].as_str() {
        let how = format!(
            "X: DISPLAY={display} xdotool mousemove 100 200 click 1. While a person holds the box, XTEST input, SendEvent, WarpPointer and SetInputFocus answer BadAccess (BOX_HELD_BY_PERSON); every other request still answers."
        );
        return Ok((display.to_string(), how));
    }
    let url = at["cdp"].as_str().ok_or_else(|| {
        anyhow::anyhow!("core answered no CDP URL, adb socket or X display: {answer}")
    })?;
    let how = format!(
        "Playwright: chromium.connectOverCDP(\"{url}\"); chrome-devtools-mcp: --browserUrl {url}. While a person holds the box, input and navigation answer BOX_HELD_BY_PERSON; reads still answer."
    );
    Ok((url.to_string(), how))
}

/// The page script `box mark` runs through the box's `eval`: one fixed SVG layer (`#forge-mark`)
/// over the viewport, so the next screenshot carries the mark. Refuses by name a shape or a target
/// it cannot draw.
fn mark_script(
    shape: &str,
    selector: Option<&str>,
    at: Option<&str>,
    label: Option<&str>,
    mask: &[String],
    clear: bool,
) -> anyhow::Result<String> {
    const CLEAR: &str = "document.getElementById('forge-mark')?.remove();document.querySelectorAll('[data-forge-masked]').forEach(e=>{e.style.removeProperty('filter');e.removeAttribute('data-forge-masked')});";
    if clear {
        return Ok(format!("(()=>{{{CLEAR}return 'cleared'}})()"));
    }
    anyhow::ensure!(
        matches!(shape, "circle" | "box" | "arrow"),
        "MARK_SHAPE: `{shape}` is not a shape; use circle, box or arrow"
    );
    let target = match (selector, at) {
        (Some(sel), None) => json!({ "selector": sel }),
        (None, Some(at)) => {
            let n: Vec<f64> = at
                .split(',')
                .filter_map(|v| v.trim().parse().ok())
                .collect();
            anyhow::ensure!(
                n.len() == 4 && at.split(',').count() == 4 && n[2] > 0.0 && n[3] > 0.0,
                "MARK_TARGET: --at is x,y,w,h in viewport pixels, w and h above zero (got `{at}`)"
            );
            json!({ "rect": n })
        }
        _ => anyhow::bail!(
            "MARK_TARGET: name the region with exactly one of --selector or --at x,y,w,h"
        ),
    };
    let spec = json!({ "shape": shape, "target": target, "label": label, "mask": mask });
    Ok(format!(
        r#"(()=>{{const s={spec};let nm=0;for(const q of s.mask){{let l;try{{l=document.querySelectorAll(q)}}catch(x){{return 'MARK_MASK: `'+q+'` is not a CSS selector'}}if(!l.length)return 'MARK_MASK: no element matches '+q;l.forEach(e=>{{e.style.setProperty('filter','blur(9px)','important');e.setAttribute('data-forge-masked','1');nm++}})}}let r;if(s.target.rect){{const[x,y,w,h]=s.target.rect;r={{left:x,top:y,width:w,height:h}}}}else{{const e=document.querySelector(s.target.selector);if(!e)return 'MARK_NO_MATCH: '+s.target.selector;e.scrollIntoView({{block:'center',inline:'center'}});r=e.getBoundingClientRect()}}const N='http://www.w3.org/2000/svg';let g=document.getElementById('forge-mark');if(!g){{g=document.createElementNS(N,'svg');g.id='forge-mark';g.setAttribute('style','position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483647;pointer-events:none');document.body.appendChild(g)}}const c='#e11d48';const add=(t,a)=>{{const n=document.createElementNS(N,t);for(const k in a)n.setAttribute(k,a[k]);g.appendChild(n);return n}};const cx=r.left+r.width/2,cy=r.top+r.height/2;if(s.shape==='circle')add('ellipse',{{cx,cy,rx:r.width/2*1.2+8,ry:r.height/2*1.2+8,fill:'none',stroke:c,'stroke-width':4}});else if(s.shape==='box')add('rect',{{x:r.left-4,y:r.top-4,width:r.width+8,height:r.height+8,fill:'none',stroke:c,'stroke-width':4}});else{{const x1=Math.max(16,r.left-90),y1=Math.max(16,r.top-90),x2=r.left-2,y2=r.top-2,a=Math.atan2(y2-y1,x2-x1);add('line',{{x1,y1,x2,y2,stroke:c,'stroke-width':4}});add('polygon',{{points:x2+','+y2+' '+(x2-16*Math.cos(a-0.45))+','+(y2-16*Math.sin(a-0.45))+' '+(x2-16*Math.cos(a+0.45))+','+(y2-16*Math.sin(a+0.45)),fill:c}})}}if(s.label){{const t=add('text',{{x:Math.max(8,r.left),y:Math.max(24,r.top-14),fill:c,'font-size':20,'font-weight':700,'font-family':'sans-serif','paint-order':'stroke',stroke:'#fff','stroke-width':4}});t.textContent=s.label}}return 'marked, masked '+nm}})()"#
    ))
}

/// The run named, else `$FORGE_RUN`.
fn run_of(run: Option<String>) -> Option<String> {
    run.or_else(|| std::env::var("FORGE_RUN").ok())
        .filter(|r| !r.trim().is_empty())
}

async fn act(
    ctx: &Ctx,
    box_id: &str,
    run: Option<String>,
    command: Vec<String>,
) -> anyhow::Result<()> {
    let client = match super::api::rest_client(ctx)? {
        Ok(c) => c,
        Err(why) => {
            eprintln!("{why}");
            std::process::exit(2);
        }
    };
    let run = run_of(run);
    let mut body = json!({ "command": command });
    if let Some(r) = &run {
        body["runId"] = r.clone().into();
    }
    let resp = call(
        &client,
        "POST",
        &format!("boxes/{box_id}/acts"),
        Some(body.to_string()),
        run.as_deref(),
    )
    .await?;
    let (mut record, hand_back) = act_of(answered(&resp));
    if let Some(said) = hand_back {
        eprintln!("{said}");
    }
    let deadline = tokio::time::Instant::now() + Duration::from_secs(300);
    while record["state"] == "pending" && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let after = record["seq"].as_i64().unwrap_or(1) - 1;
        let feed = call(
            &client,
            "GET",
            &format!("boxes/{box_id}/acts?after={after}"),
            None,
            run.as_deref(),
        )
        .await?;
        if let Some(found) = find_act(&answered(&feed), &record["id"]) {
            record = found;
        }
    }
    std::process::exit(print_act(&record));
}

async fn call(
    client: &runner_transport::CoreClient,
    method: &str,
    path: &str,
    data: Option<String>,
    run: Option<&str>,
) -> anyhow::Result<Response> {
    let cfg = Config::load()?;
    let env_slug = std::env::var("FORGE_PROJECT_SLUG").ok();
    let bindings: Vec<String> = cfg.bindings.keys().cloned().collect();
    let spec = RequestSpec {
        path,
        method: Some(method),
        data: data.as_deref(),
        fields: &[],
        stdin: None,
        form: &[],
        project: None,
        headers: &[],
        include: false,
    };
    let sources = SlugSources {
        env: env_slug.as_deref(),
        bindings: &bindings,
    };
    let mut req = build(&spec, &sources).map_err(anyhow::Error::msg)?;
    if let Some(run) = run {
        req.headers.push((
            super::api::run_self::RUN_HEADER.to_string(),
            run.to_string(),
        ));
    }
    Ok(run_api(client, &req).await)
}

/// Core's answer, or the refusal said by name and the call's exit code taken.
fn answered(resp: &Response) -> Value {
    if resp.outcome.exit_code != 0 {
        let said = String::from_utf8_lossy(&resp.refused_body);
        eprintln!("{}: {}", resp.outcome.code, said.trim());
        if !resp.stderr.is_empty() {
            eprintln!("{}", resp.stderr);
        }
        std::process::exit(resp.outcome.exit_code);
    }
    serde_json::from_slice(&resp.stdout).unwrap_or(Value::Null)
}

/// Core's answer to an act (`{ act, personActed? }`, `AgentActAnswer`): the act's record, and a
/// line saying a person acted on the box since this agent's previous act, where one did.
fn act_of(mut answer: Value) -> (Value, Option<String>) {
    let said = answer.get("personActed").map(|p| {
        format!(
            "a person acted on this box since your last act ({} input(s)); read them: forge-runner api {}",
            p["inputs"],
            p["feed"].as_str().unwrap_or("").trim_start_matches("/api/")
        )
    });
    (answer["act"].take(), said)
}

/// The act named `id` in a feed answer (`{ acts: [...] }` or a bare list).
fn find_act(feed: &Value, id: &Value) -> Option<Value> {
    feed.get("acts")
        .unwrap_or(feed)
        .as_array()?
        .iter()
        .find(|a| &a["id"] == id)
        .cloned()
}

/// Print an act as its driver printed it; the exit code to leave with.
pub fn print_act(record: &Value) -> i32 {
    match record["state"].as_str() {
        Some("done") | Some("failed") => {
            print!("{}", record["stdout"].as_str().unwrap_or_default());
            eprint!("{}", record["stderr"].as_str().unwrap_or_default());
            record["exitCode"].as_i64().unwrap_or(1) as i32
        }
        Some("refused") => {
            eprintln!("{}", record["refusal"].as_str().unwrap_or("refused"));
            6
        }
        Some("pending") => {
            eprintln!("the act is still pending on the box; read it with `forge-runner api boxes/<box>/acts`");
            10
        }
        _ => {
            eprintln!("core answered no act record: {record}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn doctor_names_a_served_mode_with_its_pins_and_an_unserved_one_with_its_fix() {
        let served = runner_box::modes::ModeReport {
            mode: "browser",
            serves: true,
            lacks: vec![],
            fix: None,
            cost: runner_box::modes::base_cost("browser"),
            versions: [("agent-browser".to_string(), "0.43.0".to_string())].into(),
        };
        assert_eq!(
            mode_line(&served),
            "[ok]   browser  serves (agent-browser 0.43.0)"
        );
        let ios = runner_box::modes::no_mac();
        assert_eq!(
            mode_line(&ios),
            "[--]   ios      lacks a macOS host with the iOS Simulator"
        );
    }

    #[test]
    fn attach_prints_the_cdp_url_alone_and_says_how_to_connect() {
        let (url, how) = attach_lines(&json!({
            "box": { "id": "b" },
            "attach": { "mode": "browser", "cdp": "http://127.0.0.1:41733" }
        }))
        .unwrap();
        assert_eq!(url, "http://127.0.0.1:41733");
        assert!(
            how.contains("connectOverCDP(\"http://127.0.0.1:41733\")"),
            "{how}"
        );
        assert!(how.contains("--browserUrl http://127.0.0.1:41733"), "{how}");
        assert!(attach_lines(&json!({ "box": {} })).is_err());
        let (socket, how) = attach_lines(&json!({
            "attach": { "mode": "android", "adb": "tcp:127.0.0.1:41801", "serial": "emulator-5556" }
        }))
        .unwrap();
        assert_eq!(socket, "tcp:127.0.0.1:41801");
        assert!(
            how.contains("ADB_SERVER_SOCKET=tcp:127.0.0.1:41801 adb -s emulator-5556"),
            "{how}"
        );
        assert!(how.contains("-P 41801"), "{how}");
        let (display, how) = attach_lines(&json!({
            "attach": { "mode": "desktop", "display": "127.0.0.1:200" }
        }))
        .unwrap();
        assert_eq!(display, "127.0.0.1:200");
        assert!(how.contains("DISPLAY=127.0.0.1:200 xdotool"), "{how}");
    }

    #[test]
    fn a_mark_draws_one_layer_and_refuses_what_it_cannot_draw_by_name() {
        let s = mark_script("circle", Some(".col"), None, Some("cut off"), &[], false).unwrap();
        assert!(
            s.contains("forge-mark") && s.contains("\"selector\":\".col\""),
            "{s}"
        );
        assert!(mark_script("box", None, Some("10,20,30,40"), None, &[], false).is_ok());
        assert!(mark_script("x", Some("a"), None, None, &[], false)
            .unwrap_err()
            .to_string()
            .contains("MARK_SHAPE"));
        for bad in [Some("1,2,3"), Some("1,2,0,4"), Some("a,b,c,d")] {
            let e = mark_script("box", None, bad, None, &[], false)
                .unwrap_err()
                .to_string();
            assert!(e.contains("MARK_TARGET"), "{e}");
        }
        assert!(mark_script("box", None, None, None, &[], false)
            .unwrap_err()
            .to_string()
            .contains("MARK_TARGET"));
        let masked = mark_script(
            "box",
            Some(".c"),
            None,
            None,
            &[".name".to_string(), "td.phone".to_string()],
            false,
        )
        .unwrap();
        assert!(
            masked.contains("\"mask\":[\".name\",\"td.phone\"]") && masked.contains("blur(9px)"),
            "{masked}"
        );
        let clear = mark_script("box", None, None, None, &[], true).unwrap();
        assert!(clear.contains("remove()") && clear.contains("data-forge-masked"));
    }

    #[test]
    fn an_act_exits_with_the_drivers_code_and_a_refusal_with_six() {
        assert_eq!(
            print_act(&json!({ "state": "done", "exitCode": 3, "stdout": "", "stderr": "" })),
            3
        );
        assert_eq!(
            print_act(&json!({ "state": "refused", "refusal": "BOX_HELD_BY_PERSON" })),
            6
        );
        let feed =
            json!({ "acts": [{ "id": "a", "state": "pending" }, { "id": "b", "state": "done" }] });
        let (act, said) = act_of(json!({
            "act": { "id": "c", "state": "done", "exitCode": 0, "stdout": "ok" },
            "personActed": { "inputs": 2, "feed": "/api/boxes/x/acts?by=person&after=4" }
        }));
        assert_eq!(print_act(&act), 0, "the record is read from `act`");
        assert!(said
            .unwrap()
            .ends_with("forge-runner api boxes/x/acts?by=person&after=4"));
        assert_eq!(act_of(json!({ "act": { "state": "pending" } })).1, None);
        assert_eq!(find_act(&feed, &json!("b")).unwrap()["state"], "done");
    }
}
