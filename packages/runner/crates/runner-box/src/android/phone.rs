//! What a judge sets and reads on an android box as a person's phone (ISS-2284, REQ-161): the soft
//! keyboard, the viewport in dp, a store build installed and opened, and keyboard-open evidence.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use serde_json::{json, Value};

use super::Android;
use crate::act::Outcome;
use crate::record;

pub const HELPER_PACKAGE: &str = "com.callstack.agentdevice.imehelper/";
const KEYBOARDS: [(&str, &str); 3] = [
    ("gboard", "com.google.android.inputmethod.latin/"),
    ("aosp", "com.android.inputmethod.latin/"),
    ("helper", HELPER_PACKAGE),
];
const MIN_DENSITY: u32 = 120;
const MIN_DP: u32 = 240;
const SHORT: Duration = Duration::from_secs(20);

pub fn is_helper(ime: &str) -> bool {
    ime.starts_with(HELPER_PACKAGE)
}

pub fn keyboard_of(name: &str, installed: &str) -> Result<String, String> {
    let ids: Vec<&str> = installed
        .lines()
        .map(str::trim)
        .filter(|l| l.contains('/'))
        .collect();
    let prefix = KEYBOARDS
        .iter()
        .find(|(n, _)| n.eq_ignore_ascii_case(name))
        .map(|(_, p)| *p);
    let found = ids
        .iter()
        .find(|id| prefix.map_or(**id == name, |p| id.starts_with(p)));
    found.map(|id| id.to_string()).ok_or_else(|| {
        format!(
            "no keyboard `{name}` is installed on this emulator: name gboard, aosp or helper, or an input method id it lists ({})",
            if ids.is_empty() { "none".to_string() } else { ids.join(", ") }
        )
    })
}

pub fn fit(dp: (u32, u32), physical: (u32, u32), density: u32) -> Result<(u32, u32, u32), String> {
    let (w, h) = dp;
    if w < MIN_DP || h < MIN_DP {
        return Err(format!(
            "a viewport of {w}x{h} dp is under the {MIN_DP} dp an android box shows: name one such as 360 720"
        ));
    }
    let most = (physical.0 * 160 / w).min(physical.1 * 160 / h);
    let d = density.min(most);
    if d < MIN_DENSITY {
        return Err(format!(
            "a viewport of {w}x{h} dp does not fit this emulator's {}x{} px screen at {MIN_DENSITY} dpi or more: name a phone size such as 360 720 or 411 914",
            physical.0, physical.1
        ));
    }
    Ok(((w * d).div_ceil(160), (h * d).div_ceil(160), d))
}

fn pick(said: &str, prefix: &str) -> Option<String> {
    said.lines()
        .find_map(|l| l.trim().strip_prefix(prefix))
        .map(|v| v.trim().to_string())
}

fn pair(v: &str) -> Option<(u32, u32)> {
    let (w, h) = v.split_once('x')?;
    Some((w.trim().parse().ok()?, h.trim().parse().ok()?))
}

pub fn input_shown(dumpsys: &str) -> Option<bool> {
    dumpsys
        .split_whitespace()
        .find_map(|w| match w.strip_prefix("mInputShown=")? {
            "true" => Some(true),
            "false" => Some(false),
            _ => None,
        })
}

pub fn foreground(activities: &str) -> Option<String> {
    activities
        .lines()
        .filter(|l| l.contains("ResumedActivity"))
        .find_map(|l| l.split_whitespace().find(|w| w.contains('/')))
        .map(|w| w.trim_end_matches('}').to_string())
}

fn packages(list: &str) -> BTreeSet<String> {
    list.lines()
        .filter_map(|l| l.trim().strip_prefix("package:"))
        .map(str::to_string)
        .collect()
}

fn apk_of(app: &str) -> Result<(), String> {
    let bare = app
        .split(['?', '#'])
        .next()
        .unwrap_or(app)
        .to_ascii_lowercase();
    if bare.ends_with(".apk") {
        return Ok(());
    }
    if bare.ends_with(".aab") {
        return Err(format!(
            "{app} is an .aab, the bundle a store takes, which no device installs: hand the box a universal .apk (`bundletool build-apks --mode=universal`, or an EAS build whose profile sets `\"android\": {{ \"buildType\": \"apk\" }}`)"
        ));
    }
    Err(format!(
        "an android box installs an .apk, and {app} is none"
    ))
}

impl Android {
    fn shell(&self, args: &[&str]) -> Vec<String> {
        std::iter::once("shell")
            .chain(args.iter().copied())
            .map(str::to_string)
            .collect()
    }

    async fn sh(&self, args: &[&str]) -> Result<String, String> {
        let all = self.shell(args);
        let all: Vec<&str> = all.iter().map(String::as_str).collect();
        self.adb_again(&all, SHORT).await
    }

    fn box_dir(&self) -> PathBuf {
        self.state_dir
            .parent()
            .map_or_else(|| self.state_dir.clone(), Path::to_path_buf)
    }

    fn chosen_keyboard(&self) -> Option<String> {
        self.keyboard
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    pub fn real_keyboard(&self) -> bool {
        self.chosen_keyboard().is_some()
    }

    /// After a driver act: agent-device rebinds its helper in a session it opened with it, which
    /// would hide the keyboard `set keyboard` chose. Set that one again and say so.
    pub async fn keep_keyboard(&self, out: &mut Outcome) {
        let Some(id) = self.chosen_keyboard() else {
            return;
        };
        let now = self
            .sh(&["settings", "get", "secure", "default_input_method"])
            .await;
        if !now.is_ok_and(|n| is_helper(n.trim())) {
            return;
        }
        let said = match self.sh(&["ime", "set", &id]).await {
            Ok(_) => format!("agent-device put its automation helper back as the keyboard; the box set {id} again, the keyboard `set keyboard` chose"),
            Err(e) => {
                if out.exit_code == 0 {
                    out.exit_code = 1;
                }
                format!("agent-device put its automation helper back as the keyboard, and setting {id} again failed: {e}")
            }
        };
        if !out.stderr.is_empty() && !out.stderr.ends_with('\n') {
            out.stderr.push('\n');
        }
        out.stderr.push_str(&said);
    }

    pub async fn set_keyboard(&self, name: &str) -> Result<Value, String> {
        let id = keyboard_of(name, &self.sh(&["ime", "list", "-a", "-s"]).await?)?;
        self.sh(&["ime", "enable", &id]).await?;
        self.sh(&["ime", "set", &id]).await?;
        if !is_helper(&id) {
            self.sh(&[
                "settings",
                "put",
                "secure",
                "show_ime_with_hard_keyboard",
                "1",
            ])
            .await?;
        }
        let now = self
            .sh(&["settings", "get", "secure", "default_input_method"])
            .await?;
        if now.trim() != id {
            return Err(format!(
                "asked for the keyboard {id}, and Android kept {}",
                now.trim()
            ));
        }
        *self.keyboard.lock().unwrap_or_else(|p| p.into_inner()) =
            (!is_helper(&id)).then(|| id.clone());
        Ok(json!({ "ime": id, "real": !is_helper(&id) }))
    }

    pub async fn viewport(&self) -> Result<Value, String> {
        let size = self.sh(&["wm", "size"]).await?;
        let density = self.sh(&["wm", "density"]).await?;
        let at = |s: &str, k: &str| {
            pick(s, &format!("Override {k}:")).or_else(|| pick(s, &format!("Physical {k}:")))
        };
        let px = at(&size, "size")
            .as_deref()
            .and_then(pair)
            .ok_or_else(|| format!("`wm size` said no size: {}", size.trim()))?;
        let d: u32 = at(&density, "density")
            .and_then(|v| v.parse().ok())
            .ok_or_else(|| format!("`wm density` said no density: {}", density.trim()))?;
        self.size_from(&size);
        let dp = |v: u32| (v * 160 + d / 2) / d;
        Ok(
            json!({ "width": dp(px.0), "height": dp(px.1), "px": { "width": px.0, "height": px.1 }, "density": d }),
        )
    }

    pub async fn set_viewport(&self, dp: Option<(u32, u32)>) -> Result<Value, String> {
        let Some((w, h)) = dp else {
            self.sh(&["wm", "size", "reset"]).await?;
            self.sh(&["wm", "density", "reset"]).await?;
            return self.viewport().await;
        };
        let size = self.sh(&["wm", "size"]).await?;
        let density = self.sh(&["wm", "density"]).await?;
        let physical = pick(&size, "Physical size:")
            .as_deref()
            .and_then(pair)
            .ok_or_else(|| format!("`wm size` said no physical size: {}", size.trim()))?;
        let phys_d = pick(&density, "Physical density:")
            .and_then(|v| v.parse().ok())
            .ok_or_else(|| format!("`wm density` said no physical density: {}", density.trim()))?;
        let (pw, ph, d) = fit((w, h), physical, phys_d)?;
        self.sh(&["wm", "density", &d.to_string()]).await?;
        self.sh(&["wm", "size", &format!("{pw}x{ph}")]).await?;
        let now = self.viewport().await?;
        if now["width"] != json!(w) || now["height"] != json!(h) {
            return Err(format!(
                "asked for a {w}x{h} dp viewport, and Android shows {}x{} dp",
                now["width"], now["height"]
            ));
        }
        Ok(now)
    }

    pub async fn install(&self, app: &str, within: Duration) -> Result<String, String> {
        apk_of(app)?;
        let apk = if app.starts_with("https://") {
            let at = self.box_dir().join("app.apk");
            crate::ios::download(app, &at).await?;
            at
        } else {
            PathBuf::from(app)
        };
        let before = packages(&self.sh(&["pm", "list", "packages", "-3"]).await?);
        let path = apk.to_string_lossy().into_owned();
        self.adb(&["install", "-r", &path], within)
            .await
            .map_err(|e| format!("the build {app} did not install: {e}"))?;
        let after = packages(&self.sh(&["pm", "list", "packages", "-3"]).await?);
        let added: Vec<&String> = after.difference(&before).collect();
        let [pkg] = added.as_slice() else {
            return Err(format!("the build {app} installed but added {} packages ({added:?}), so the box cannot tell which one it is", added.len()));
        };
        *self.app.lock().unwrap_or_else(|p| p.into_inner()) = Some(pkg.to_string());
        Ok(pkg.to_string())
    }

    pub async fn launch(&self, pkg: &str, until: tokio::time::Instant) -> Result<(), String> {
        self.sh(&[
            "monkey",
            "-p",
            pkg,
            "-c",
            "android.intent.category.LAUNCHER",
            "1",
        ])
        .await?;
        loop {
            let front = foreground(&self.sh(&["dumpsys", "activity", "activities"]).await?);
            if front
                .as_deref()
                .is_some_and(|f| f.starts_with(&format!("{pkg}/")))
            {
                return Ok(());
            }
            if tokio::time::Instant::now() >= until {
                return Err(format!(
                    "the build installed as {pkg} but never came to the front: {front:?} did"
                ));
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    }

    pub async fn ready(
        &self,
        viewport: Option<(u32, u32)>,
        app: Option<&str>,
        url: Option<&str>,
        until: tokio::time::Instant,
    ) -> Result<(), String> {
        if let Some(v) = viewport {
            self.set_viewport(Some(v)).await?;
        }
        if let Some(app) = app {
            let pkg = self.install(app, Duration::from_secs(180)).await?;
            self.launch(&pkg, until).await?;
        }
        if let Some(url) = url {
            self.navigate(url).await?;
        }
        Ok(())
    }

    async fn build(&self) -> Result<Value, String> {
        let Some(pkg) = self.app.lock().unwrap_or_else(|p| p.into_inner()).clone() else {
            return Ok(Value::Null);
        };
        let said = self.sh(&["dumpsys", "package", &pkg]).await?;
        let field = |k: &str| {
            said.split_whitespace()
                .find_map(|w| w.strip_prefix(k))
                .map(str::to_string)
        };
        Ok(
            json!({ "package": pkg, "versionName": field("versionName="), "versionCode": field("versionCode=") }),
        )
    }

    pub async fn keyboard(&self) -> Result<Value, String> {
        let ime = self
            .sh(&["settings", "get", "secure", "default_input_method"])
            .await?;
        let shown = input_shown(&self.sh(&["dumpsys", "input_method"]).await?);
        Ok(json!({ "ime": ime.trim(), "real": !is_helper(ime.trim()), "shown": shown }))
    }

    pub async fn phone(&self) -> Result<Value, String> {
        let front = foreground(&self.sh(&["dumpsys", "activity", "activities"]).await?);
        Ok(json!({
            "viewport": self.viewport().await?,
            "keyboard": self.keyboard().await?,
            "foreground": front,
            "app": self.build().await?,
        }))
    }

    async fn shot(&self) -> Result<PathBuf, String> {
        let dir = self.box_dir().join("shots");
        std::fs::create_dir_all(&dir).map_err(|e| format!("cannot make {}: {e}", dir.display()))?;
        let n = std::fs::read_dir(&dir).map(|d| d.count()).unwrap_or(0) + 1;
        let at = dir.join(format!(
            "{n:04}-{}.png",
            record::iso(SystemTime::now()).replace(':', "")
        ));
        let on_device = "/sdcard/forge-box-shot.png";
        self.sh(&["screencap", "-p", on_device]).await?;
        self.adb_again(&["pull", on_device, &at.to_string_lossy()], SHORT)
            .await?;
        Ok(at)
    }

    pub async fn phone_shot(&self, keyboard_open: bool) -> Result<(Value, Option<String>), String> {
        let before = self.keyboard().await?;
        let at = self.shot().await?;
        let mut state = self.phone().await?;
        state["shot"] = json!(at.to_string_lossy());
        if !keyboard_open {
            return Ok((state, None));
        }
        let after = &state["keyboard"];
        let fault = if !after["real"].as_bool().unwrap_or(false) {
            Some(format!("the keyboard is the automation helper ({}), which draws no keyboard: `set keyboard gboard` first", after["ime"]))
        } else if before["shown"] != json!(true) || after["shown"] != json!(true) {
            Some(format!("the keyboard was not shown while this shot was taken (mInputShown {} then {}): it is no evidence of the input with the keyboard open", before["shown"], after["shown"]))
        } else {
            None
        };
        Ok((state, fault))
    }
}

pub fn dp_args(args: &[String]) -> Result<Option<(u32, u32)>, String> {
    match args {
        [r] if r == "reset" => Ok(None),
        [w, h] => match (w.parse(), h.parse()) {
            (Ok(w), Ok(h)) => Ok(Some((w, h))),
            _ => Err(format!(
                "`set viewport {w} {h}` takes a width and height in dp, such as 360 720"
            )),
        },
        _ => Err("`set viewport` takes a width and height in dp, such as 360 720, or reset".into()),
    }
}

fn answered(started: Instant, r: Result<(Value, Option<String>), String>) -> Outcome {
    match r {
        Ok((v, fault)) => Outcome {
            exit_code: i32::from(fault.is_some()),
            stdout: v.to_string(),
            stderr: fault.unwrap_or_default(),
            duration_ms: started.elapsed().as_millis() as u64,
        },
        Err(why) => Outcome {
            exit_code: 2,
            ..Outcome::failed(why, started)
        },
    }
}

pub async fn act(a: &Android, command: &[String]) -> Option<Outcome> {
    let started = Instant::now();
    let words: Vec<&str> = command.iter().map(String::as_str).collect();
    let r = match words.as_slice() {
        ["set", "keyboard", name] => a
            .set_keyboard(name)
            .await
            .map(|v| (json!({ "keyboard": v }), None)),
        ["set", "keyboard", ..] => {
            Err("`set keyboard` takes one name: gboard, aosp, helper or an input method id".into())
        }
        ["set", "viewport", ..] => match dp_args(&command[2..]) {
            Ok(dp) => a
                .set_viewport(dp)
                .await
                .map(|v| (json!({ "viewport": v }), None)),
            Err(e) => Err(e),
        },
        ["phone"] => a.phone().await.map(|v| (v, None)),
        ["phone", "shot", ..] => return None,
        ["phone", ..] => Err(PHONE_USE.into()),
        _ => return None,
    };
    Some(answered(started, r))
}

const PHONE_USE: &str = "`phone` reads the box as a phone; `phone shot` adds a screenshot, and `phone shot --keyboard` fails unless a real keyboard is shown";

/// `phone shot`, and where its PNG is, which the device attaches to the box's issue as the act's shot.
pub async fn shot_act(a: &Android, command: &[String]) -> Option<(Outcome, PathBuf)> {
    let started = Instant::now();
    let words: Vec<&str> = command.iter().map(String::as_str).collect();
    let keyboard = match words.as_slice() {
        ["phone", "shot"] => false,
        ["phone", "shot", "--keyboard"] => true,
        ["phone", "shot", ..] => {
            return Some((answered(started, Err(PHONE_USE.into())), PathBuf::new()))
        }
        _ => return None,
    };
    let r = a.phone_shot(keyboard).await;
    let at = r
        .as_ref()
        .ok()
        .and_then(|(v, _)| v["shot"].as_str().map(PathBuf::from))
        .unwrap_or_default();
    Some((answered(started, r), at))
}

pub fn driver_args(a: &Android, args: &[String]) -> Vec<String> {
    let mut out = args.to_vec();
    let arms = matches!(
        args.first().map(String::as_str),
        Some("open" | "test" | "replay")
    );
    if arms && a.real_keyboard() && !args.iter().any(|x| x == "--no-test-ime") {
        out.push("--no-test-ime".into());
    }
    out
}

#[cfg(all(test, unix))]
mod tests;
