//! An ios box (ISS-2378): a fresh iPhone simulator on a Mac, made, booted and driven by `xcrun simctl` and agent-device.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use serde_json::Value;

use crate::{act, proc, record};

pub struct Tools {
    pub xcrun: PathBuf,
    pub plutil: PathBuf,
    pub tar: PathBuf,
    pub agent_device: PathBuf,
    pub node_dir: Option<PathBuf>,
    pub device: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Pick {
    pub runtime_id: String,
    pub runtime_name: String,
    pub device_id: String,
    pub device_name: String,
}

pub const NO_RUNTIME: &str = "an iOS Simulator runtime (Xcode > Settings > Components)";

fn version_key(v: &str) -> Vec<u64> {
    v.split('.').map(|p| p.parse().unwrap_or(0)).collect()
}

fn is_ios_runtime(r: &Value) -> bool {
    let id = r["identifier"].as_str().unwrap_or_default();
    let ios = r["platform"].as_str() == Some("iOS") || id.contains("SimRuntime.iOS");
    ios && r["isAvailable"].as_bool().unwrap_or(false)
}

pub fn pick(list: &str, wanted: Option<&str>) -> Result<Pick, String> {
    let v: Value = serde_json::from_str(list).map_err(|_| NO_RUNTIME.to_string())?;
    let runtime = v["runtimes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| is_ios_runtime(r))
        .max_by_key(|r| version_key(r["version"].as_str().unwrap_or("0")))
        .ok_or_else(|| NO_RUNTIME.to_string())?;
    let runtime_name = runtime["name"].as_str().unwrap_or("iOS").to_string();
    let supported = runtime["supportedDeviceTypes"]
        .as_array()
        .or_else(|| v["devicetypes"].as_array());
    let iphones: Vec<&Value> = supported
        .into_iter()
        .flatten()
        .filter(|d| d["productFamily"].as_str() == Some("iPhone"))
        .collect();
    let chosen = match wanted {
        Some(name) => iphones.iter().find(|d| d["name"].as_str() == Some(name)),
        None => iphones.last(),
    };
    let Some(device) = chosen else {
        let held: Vec<&str> = iphones.iter().filter_map(|d| d["name"].as_str()).collect();
        return Err(match wanted {
            Some(name) => format!(
                "the iPhone `{name}` in {runtime_name} (`[box] ios_device`; it holds {})",
                if held.is_empty() {
                    "none".to_string()
                } else {
                    held.join(", ")
                }
            ),
            None => format!("an iPhone device type in {runtime_name}"),
        });
    };
    Ok(Pick {
        runtime_id: runtime["identifier"]
            .as_str()
            .unwrap_or_default()
            .to_string(),
        runtime_name,
        device_id: device["identifier"]
            .as_str()
            .unwrap_or_default()
            .to_string(),
        device_name: device["name"].as_str().unwrap_or_default().to_string(),
    })
}

#[derive(Debug, Clone, PartialEq)]
pub enum Source {
    App(PathBuf),
    Archive(PathBuf),
    Download { url: String, file: &'static str },
}

pub fn source_of(app: &str) -> Result<Source, String> {
    let bare = app
        .split(['?', '#'])
        .next()
        .unwrap_or(app)
        .to_ascii_lowercase();
    let archive = [".tar.gz", ".tgz", ".tar", ".zip"]
        .into_iter()
        .find(|e| bare.ends_with(e));
    let is_app = bare.trim_end_matches('/').ends_with(".app");
    match (app.starts_with("https://"), app.starts_with('/'), archive, is_app) {
        (true, _, Some(ext), _) => Ok(Source::Download {
            url: app.to_string(),
            file: if ext == ".zip" { "build.zip" } else { "build.tar.gz" },
        }),
        (false, true, Some(_), _) => Ok(Source::Archive(PathBuf::from(app))),
        (false, true, None, true) => Ok(Source::App(PathBuf::from(app))),
        _ => Err(format!(
            "the app {app:?} is neither a .app, a .zip nor a .tar.gz at an absolute path or an https:// URL"
        )),
    }
}

pub fn find_app(dir: &Path) -> Result<PathBuf, String> {
    let mut found = Vec::new();
    let mut level = vec![dir.to_path_buf()];
    for _ in 0..4 {
        let mut next = Vec::new();
        for d in level {
            for e in std::fs::read_dir(&d).into_iter().flatten().flatten() {
                let p = e.path();
                let name = e.file_name().to_string_lossy().into_owned();
                if !p.is_dir() || name.starts_with("._") || name == "__MACOSX" {
                    continue;
                }
                if name.ends_with(".app") {
                    found.push(p);
                } else {
                    next.push(p);
                }
            }
        }
        level = next;
    }
    match found.len() {
        1 => Ok(found.remove(0)),
        0 => Err("the build holds no .app".into()),
        _ => Err(format!(
            "the build holds {} .app bundles, so which to install is not known: {}",
            found.len(),
            found
                .iter()
                .map(|p| p.display().to_string())
                .collect::<Vec<_>>()
                .join(", ")
        )),
    }
}

pub fn bundle_of(info: &str) -> Result<String, String> {
    let v: Value = serde_json::from_str(info)
        .map_err(|e| format!("the app's Info.plist did not read: {e}"))?;
    let platform = v["DTPlatformName"].as_str().unwrap_or_default();
    if !platform.is_empty() && platform != "iphonesimulator" {
        return Err(format!(
            "this .app is built for {platform}, a physical device: an ios box installs an iPhone simulator build (an EAS profile with \"ios\": {{ \"simulator\": true }})"
        ));
    }
    v["CFBundleIdentifier"]
        .as_str()
        .filter(|b| !b.is_empty())
        .map(str::to_string)
        .ok_or_else(|| "the app's Info.plist names no CFBundleIdentifier".into())
}

pub fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 24 || &bytes[..8] != b"\x89PNG\r\n\x1a\n" {
        return None;
    }
    let be = |at: usize| u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap_or_default());
    Some((be(16), be(20)))
}

pub fn points_of((w, h): (u32, u32)) -> (u32, u32) {
    let scale = if w <= 828 { 2 } else { 3 };
    (w / scale, h / scale)
}

const SHOT_FLAGS: [&str; 6] = [
    "--out",
    "--crop-on",
    "--pixel-density",
    "--screen-mask",
    "--scale",
    "--capture-backend",
];

pub fn shot_args(args: &[String], shots: &Path) -> Vec<String> {
    shot_target(args, shots).0
}

/// The argv a screenshot act runs, and the PNG it leaves: the path it names, else a new numbered one.
pub fn shot_target(args: &[String], shots: &Path) -> (Vec<String>, Option<PathBuf>) {
    let mut out = args.to_vec();
    if args.first().map(String::as_str) != Some("screenshot") {
        return (out, None);
    }
    let named = args.iter().enumerate().skip(1).find_map(|(i, a)| {
        if args[i - 1] == "--out" {
            return Some(a);
        }
        (!a.starts_with('-') && !SHOT_FLAGS.contains(&args[i - 1].as_str())).then_some(a)
    });
    if let Some(at) = named {
        return (out, Some(PathBuf::from(at)));
    }
    let n = std::fs::read_dir(shots).map(|d| d.count()).unwrap_or(0) + 1;
    let at = shots.join(format!(
        "{n:04}-{}.png",
        record::iso(SystemTime::now()).replace(':', "")
    ));
    out.insert(1, at.to_string_lossy().into_owned());
    (out, Some(at))
}

pub struct Ios {
    box_id: String,
    pub tools: Tools,
    dir: PathBuf,
    udid: Mutex<Option<String>>,
    size: Mutex<(u32, u32)>,
    pub recording: PathBuf,
    recorder: Mutex<Option<tokio::process::Child>>,
    rotating: tokio::sync::Mutex<()>,
}

impl Ios {
    pub fn new(box_id: &str, tools: Tools, dir: PathBuf) -> Self {
        Self {
            box_id: box_id.to_string(),
            tools,
            recording: dir.join("session.mp4"),
            dir,
            udid: Mutex::new(None),
            size: Mutex::new((393, 852)),
            recorder: Mutex::new(None),
            rotating: tokio::sync::Mutex::new(()),
        }
    }

    pub fn udid(&self) -> Option<String> {
        self.udid.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }

    pub fn size(&self) -> (u32, u32) {
        *self.size.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn shots(&self) -> PathBuf {
        self.dir.join("shots")
    }

    async fn run(&self, bin: &Path, args: &[&str], within: Duration) -> Result<String, String> {
        let mut cmd = proc::command(bin, &self.box_id);
        cmd.args(args);
        let o = act::run(cmd, within).await;
        if o.exit_code == 0 {
            return Ok(o.stdout);
        }
        let name = bin.file_name().unwrap_or_default().to_string_lossy();
        Err(format!(
            "`{name} {}` exited {}: {}",
            args.join(" "),
            o.exit_code,
            o.stderr.trim()
        ))
    }

    async fn simctl(&self, args: &[&str], within: Duration) -> Result<String, String> {
        let mut all = vec!["simctl"];
        all.extend_from_slice(args);
        self.run(&self.tools.xcrun, &all, within).await
    }

    fn sim(&self) -> Result<String, String> {
        self.udid()
            .ok_or_else(|| "the box's simulator was never made".into())
    }

    pub fn driver(&self, args: &[String]) -> tokio::process::Command {
        let mut cmd = proc::command(&self.tools.agent_device, &self.box_id);
        let mut path: Vec<PathBuf> = self.tools.node_dir.clone().into_iter().collect();
        path.extend(
            std::env::var_os("PATH")
                .map(|p| std::env::split_paths(&p).collect::<Vec<_>>())
                .unwrap_or_default(),
        );
        cmd.args(shot_args(args, &self.shots()))
            .args([
                "--platform",
                "ios",
                "--udid",
                &self.udid().unwrap_or_default(),
            ])
            .env("AGENT_DEVICE_STATE_DIR", self.dir.join("device"))
            .env("PATH", std::env::join_paths(path).unwrap_or_default());
        cmd
    }

    /// A screenshot act, run once, with the PNG it left; None for any other act.
    pub async fn screenshot(&self, args: &[String]) -> Option<(act::Outcome, PathBuf)> {
        let (argv, at) = shot_target(args, &self.shots());
        let at = at?;
        Some((act::run(self.driver(&argv), act::DEADLINE).await, at))
    }

    pub async fn open(
        &self,
        app: Option<&str>,
        url: Option<&str>,
        within: Duration,
    ) -> Result<(), String> {
        for d in [self.dir.join("device"), self.shots()] {
            std::fs::create_dir_all(&d).map_err(|e| format!("cannot make {}: {e}", d.display()))?;
        }
        let list = self
            .simctl(
                &["list", "-j", "runtimes", "devicetypes"],
                Duration::from_secs(30),
            )
            .await?;
        let p = pick(&list, self.tools.device.as_deref())
            .map_err(|lack| format!("this Mac lacks {lack}"))?;
        let short: String = self.box_id.chars().take(8).collect();
        let name = format!("forge-box-{short}");
        let made = self
            .simctl(
                &["create", &name, &p.device_id, &p.runtime_id],
                Duration::from_secs(60),
            )
            .await?;
        let udid = made.trim().to_string();
        *self.udid.lock().unwrap_or_else(|p| p.into_inner()) = Some(udid.clone());
        self.simctl(&["boot", &udid], Duration::from_secs(120))
            .await?;
        self.simctl(&["bootstatus", &udid, "-b"], within).await?;
        if let Some(app) = app {
            let bundle = self.install(app).await?;
            let first = vec!["open".to_string(), bundle, "--foreground".into()];
            let o = act::run(self.driver(&first), within).await;
            if o.exit_code != 0 {
                return Err(format!(
                    "the app did not show its first screen: agent-device open exited {}: {}",
                    o.exit_code,
                    o.stderr.trim()
                ));
            }
        }
        if let Some(url) = url {
            self.navigate(url).await?;
        }
        let shot = self.dir.join("view.png");
        let at = shot.to_string_lossy().into_owned();
        self.simctl(
            &["io", &udid, "screenshot", "--type=png", &at],
            Duration::from_secs(30),
        )
        .await?;
        if let Some(px) = std::fs::read(&shot).ok().as_deref().and_then(png_size) {
            *self.size.lock().unwrap_or_else(|p| p.into_inner()) = points_of(px);
        }
        Ok(())
    }

    async fn install(&self, app: &str) -> Result<String, String> {
        let bundle_dir = match source_of(app)? {
            Source::App(p) => p,
            Source::Archive(p) => self.unpack(&p).await?,
            Source::Download { url, file } => {
                let at = self.dir.join(file);
                download(&url, &at).await?;
                self.unpack(&at).await?
            }
        };
        let info = bundle_dir.join("Info.plist").to_string_lossy().into_owned();
        let json = self
            .run(
                &self.tools.plutil,
                &["-convert", "json", "-o", "-", &info],
                Duration::from_secs(20),
            )
            .await?;
        let bundle = bundle_of(&json)?;
        let udid = self.sim()?;
        let path = bundle_dir.to_string_lossy().into_owned();
        self.simctl(&["install", &udid, &path], Duration::from_secs(180))
            .await?;
        Ok(bundle)
    }

    async fn unpack(&self, archive: &Path) -> Result<PathBuf, String> {
        let into = self.dir.join("app");
        std::fs::create_dir_all(&into)
            .map_err(|e| format!("cannot make {}: {e}", into.display()))?;
        let (a, i) = (archive.to_string_lossy(), into.to_string_lossy());
        self.run(
            &self.tools.tar,
            &["-xf", &a, "-C", &i],
            Duration::from_secs(180),
        )
        .await?;
        find_app(&into)
    }

    pub async fn navigate(&self, url: &str) -> Result<(), String> {
        let udid = self.sim()?;
        self.simctl(&["openurl", &udid, url], Duration::from_secs(30))
            .await
            .map(|_| ())
    }

    pub async fn alive(&self) -> Result<(), String> {
        let udid = self.sim()?;
        let list = self
            .simctl(&["list", "-j", "devices"], Duration::from_secs(15))
            .await?;
        let v: Value = serde_json::from_str(&list).unwrap_or_default();
        let state = v["devices"]
            .as_object()
            .into_iter()
            .flat_map(|m| m.values())
            .filter_map(Value::as_array)
            .flatten()
            .find(|d| d["udid"].as_str() == Some(udid.as_str()))
            .and_then(|d| d["state"].as_str().map(str::to_string));
        match state.as_deref() {
            Some("Booted") => Ok(()),
            Some(other) => Err(format!("the simulator {udid} is {other}, not Booted")),
            None => Err(format!("simctl lists no simulator {udid}")),
        }
    }

    pub fn shooter(&self) -> Result<Shooter, String> {
        Ok(Shooter {
            xcrun: self.tools.xcrun.clone(),
            box_id: self.box_id.clone(),
            udid: self.sim()?,
            at: self.dir.join("frame.jpg"),
        })
    }

    pub async fn record_on(&self) -> Result<(), String> {
        let _one = self.rotating.lock().await;
        self.start_recording()
    }

    pub async fn record_off(&self, file_start: SystemTime) -> Result<(), String> {
        let _one = self.rotating.lock().await;
        self.end_recording().await;
        record::seal(&self.recording, file_start).map(|_| ())
    }

    pub async fn rotate(&self, file_start: SystemTime) -> Result<SystemTime, String> {
        let _one = self.rotating.lock().await;
        self.end_recording().await;
        record::seal(&self.recording, file_start)?;
        let next = SystemTime::now();
        self.start_recording()?;
        Ok(next)
    }

    fn start_recording(&self) -> Result<(), String> {
        let udid = self.sim()?;
        let mut cmd = proc::command(&self.tools.xcrun, &self.box_id);
        cmd.args([
            "simctl",
            "io",
            &udid,
            "recordVideo",
            "--codec=h264",
            "--force",
        ])
        .arg(&self.recording)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
        let child = cmd
            .spawn()
            .map_err(|e| format!("simctl recordVideo did not start: {e}"))?;
        *self.recorder.lock().unwrap_or_else(|p| p.into_inner()) = Some(child);
        Ok(())
    }

    async fn end_recording(&self) {
        let child = self
            .recorder
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take();
        let Some(mut child) = child else { return };
        #[cfg(unix)]
        if let Some(pid) = child.id() {
            let _ = nix::sys::signal::kill(
                nix::unistd::Pid::from_raw(pid as i32),
                nix::sys::signal::Signal::SIGINT,
            );
        }
        if tokio::time::timeout(Duration::from_secs(10), child.wait())
            .await
            .is_err()
        {
            tracing::warn!(
                "[box] {}: simctl recordVideo ignored SIGINT; killed",
                self.box_id
            );
            let _ = child.kill().await;
        }
    }

    pub async fn stop(&self, recording: bool) {
        if recording {
            self.end_recording().await;
        }
        let Some(udid) = self.udid() else { return };
        let _ = act::run(self.driver(&["close".to_string()]), Duration::from_secs(15)).await;
        let _ = self
            .simctl(&["shutdown", &udid], Duration::from_secs(60))
            .await;
        if let Err(e) = self
            .simctl(&["delete", &udid], Duration::from_secs(60))
            .await
        {
            tracing::warn!(
                "[box] {}: the simulator {udid} was not deleted: {e}",
                self.box_id
            );
        }
    }
}

#[derive(Clone)]
pub struct Shooter {
    xcrun: PathBuf,
    box_id: String,
    udid: String,
    at: PathBuf,
}

impl Shooter {
    pub async fn shoot(self) -> Result<Vec<u8>, String> {
        let mut cmd = proc::command(&self.xcrun, &self.box_id);
        cmd.args(["simctl", "io", &self.udid, "screenshot", "--type=jpeg"])
            .arg(&self.at);
        let o = act::run(cmd, Duration::from_secs(10)).await;
        if o.exit_code != 0 {
            return Err(format!(
                "simctl screenshot exited {}: {}",
                o.exit_code,
                o.stderr.trim()
            ));
        }
        std::fs::read(&self.at).map_err(|e| format!("the simulator's frame did not read: {e}"))
    }
}

/// A screenshot act's outcome once its PNG went to core; where it did not, its stderr says why.
pub async fn hand_shot(
    core: &dyn crate::core::Core,
    box_id: &str,
    act_id: &str,
    mut o: act::Outcome,
    at: &Path,
) -> act::Outcome {
    if o.exit_code != 0 {
        return o;
    }
    let sent = match std::fs::read(at) {
        Ok(png) => core.shot(box_id, act_id, png).await,
        Err(e) => Err(format!("it did not read: {e}")),
    };
    if let Err(why) = sent {
        let note = format!(
            "the screenshot stays on this device at {}, attached to no issue: {why}",
            at.display()
        );
        o.stderr = act::cut(
            format!("{}{note}", o.stderr).into_bytes(),
            act::STDERR_BYTES,
        );
    }
    o
}

pub(crate) async fn download(url: &str, at: &Path) -> Result<(), String> {
    let said = |e: reqwest::Error| format!("the build at {url} did not download: {e}");
    let mut resp = reqwest::get(url)
        .await
        .map_err(said)?
        .error_for_status()
        .map_err(said)?;
    let mut file = tokio::fs::File::create(at)
        .await
        .map_err(|e| format!("cannot write {}: {e}", at.display()))?;
    while let Some(chunk) = resp.chunk().await.map_err(said)? {
        tokio::io::AsyncWriteExt::write_all(&mut file, &chunk)
            .await
            .map_err(|e| format!("cannot write {}: {e}", at.display()))?;
    }
    Ok(())
}

pub async fn serve_frames<S, F, Fut>(conn: S, every: Duration, mut shoot: F)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<Vec<u8>, String>>,
{
    use base64::Engine;
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;
    let Ok(ws) = tokio_tungstenite::accept_async(conn).await else {
        return;
    };
    let (mut tx, mut rx) = ws.split();
    let mut last: Option<Vec<u8>> = None;
    let mut seq: u64 = 0;
    let mut tick = tokio::time::interval(every);
    loop {
        tokio::select! {
            m = rx.next() => match m {
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return,
                Some(Ok(_)) => {}
            },
            _ = tick.tick() => {
                let Ok(bytes) = shoot().await else { continue };
                if last.as_ref() == Some(&bytes) {
                    continue;
                }
                seq += 1;
                let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
                let msg = serde_json::json!({ "type": "frame", "seq": seq, "data": data }).to_string();
                if tx.send(Message::Text(msg.into())).await.is_err() {
                    return;
                }
                last = Some(bytes);
            }
        }
    }
}

#[cfg(all(test, unix))]
pub(crate) mod tests;
