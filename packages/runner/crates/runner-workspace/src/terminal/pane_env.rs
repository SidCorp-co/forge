//! The environment a pane's shell is started with.

use crate::mcp::config::CLI_BORROW_VAR;

/// What a pane's shell is started with, master or job alike. `$FORGE_PROJECT_ID` and
/// `$FORGE_PROJECT_SLUG` are what a skill installed on disk names the project by: core writes the
/// id into every brief it renders, but a skill file is the same bytes for every project, and a pane
/// without them sends `projects//…` to Forge. The project's checkout credential is named under
/// [`CLI_BORROW_VAR`], so the pane's `forge-runner api` and `forge` CLI call the project as the
/// agent its checkout was provisioned for, never as this box's stored PAT. It is found by project
/// id; one an earlier runner left under a slug is moved to the id first, and where none is found
/// the journal says which binding and slug were looked for (ISS-2369).
pub fn pane_env(project_id: &str, project_slug: &str) -> Vec<(String, String)> {
    let daemon_dir = runner_platform::config::base_dir().ok();
    match daemon_dir.as_deref() {
        Some(dir) => adopt_checkout_credential(dir, project_id, project_slug),
        None => tracing::warn!(
            "[terminal] a pane for {project_slug} is starting with no checkout credential: this daemon cannot resolve its config directory, where the credential sits, so its `forge-runner api` and `forge` CLI go out as this box's stored PAT"
        ),
    }
    let (env, missing) = pane_env_in(project_id, project_slug, daemon_dir.as_deref());
    for name in &missing {
        tracing::error!(
            "[terminal] a pane for {project_slug} is starting and {}",
            unresolved(name)
        );
    }
    env
}

/// Before a pane starts: move a checkout credential an earlier runner left under a slug to the
/// project's id, saying so, or say which binding and slug were looked for where there is none.
fn adopt_checkout_credential(daemon_dir: &std::path::Path, project_id: &str, project_slug: &str) {
    use crate::checkout_key::{adopt, locate};
    match locate(daemon_dir, project_id, project_slug) {
        Ok(found) => {
            if let (_, Some(said)) = adopt(daemon_dir, project_id, found) {
                tracing::info!("[terminal] a pane for {project_slug} is starting: {said}");
            }
        }
        Err(looked) => tracing::warn!(
            "[terminal] a pane for {project_slug} is starting with {}",
            looked.says()
        ),
    }
}

/// [`pane_env`] without the lines it logs about what a pane lacks; the pane binaries it cannot
/// resolve are answered beside the environment: the read a sweep takes of what a pane started now would carry, which
/// says nothing about a pane that is starting.
pub fn pane_env_read(
    project_id: &str,
    project_slug: &str,
) -> (Vec<(String, String)>, Vec<&'static str>) {
    let daemon_dir = runner_platform::config::base_dir().ok();
    pane_env_in(project_id, project_slug, daemon_dir.as_deref())
}

/// [`pane_env_read`] for a daemon serving the config directory `daemon_dir`, which is where the
/// checkout credentials it provisioned sit.
pub fn pane_env_in(
    project_id: &str,
    project_slug: &str,
    daemon_dir: Option<&std::path::Path>,
) -> (Vec<(String, String)>, Vec<&'static str>) {
    let mut env = pane_env_from(|k| std::env::var_os(k), daemon_dir);
    let found = pane_path(
        std::env::var_os("PATH"),
        std::env::var_os("HOME").map(std::path::PathBuf::from),
        claude_dir(),
        own_dir(project_slug),
    );
    if let Some(path) = found.path {
        env.push(("PATH".into(), path));
    }
    env.push(("FORGE_PROJECT_ID".into(), project_id.into()));
    env.push(("FORGE_PROJECT_SLUG".into(), project_slug.into()));
    env.extend(checkout_credential(daemon_dir, project_id, project_slug));
    (env, found.missing)
}

/// The project's checkout credential, named by path under [`CLI_BORROW_VAR`], where this daemon's
/// provisioning left one, found by the project's id (`checkout_key::locate`). A box holds one
/// stored PAT for every project it serves, minted by a person and fenced to the projects they
/// named; each checkout's credential reaches its own project alone, so a pane carries its own
/// project's and no other.
fn checkout_credential(
    daemon_dir: Option<&std::path::Path>,
    project_id: &str,
    project_slug: &str,
) -> Option<(String, String)> {
    let found = crate::checkout_key::locate(daemon_dir?, project_id, project_slug).ok()?;
    Some((
        CLI_BORROW_VAR.to_string(),
        found.path().to_string_lossy().into_owned(),
    ))
}

fn unresolved(name: &str) -> String {
    format!(
        "no `{name}` resolves on this daemon's PATH or in the usual install directories: every plugin hook in a pane that runs `{name}` fails with `{name}: not found`. Install it, or put its directory on the runner service's PATH, and restart the pane"
    )
}

/// Every binary a pane needs that this daemon cannot resolve for it now, each
/// with what was looked for: what a pane started now fails on, read the same
/// way `pane_env` reads it, for the heartbeat to carry to core.
pub fn missing_binaries() -> Vec<runner_proto::binaries::Missing> {
    use runner_proto::binaries::Missing;
    let mut out = Vec::new();
    if let Err(e) = runner_platform::exe::own() {
        out.push(Missing::new(
            "forge-runner",
            format!(
                "{e}: a pane's `forge-runner hook|gate|run` cannot be pointed at the build serving this daemon, and resolves to whatever its inherited PATH holds"
            ),
        ));
    }
    if let Some(why) = claude_unresolved(runner_platform::process::resolve_claude_bin(), |n| {
        which::which(n).is_ok()
    }) {
        out.push(Missing::new("claude", why));
    }
    let found = pane_path(
        std::env::var_os("PATH"),
        std::env::var_os("HOME").map(std::path::PathBuf::from),
        claude_dir(),
        None,
    );
    for name in found.missing {
        out.push(Missing::new(name, unresolved(name)));
    }
    out
}

/// Why `bin`, the `claude` this daemon starts panes with, cannot be run, or
/// `None` where it can. A bare name is what `resolve_claude_bin` falls back to
/// when no install directory held one, and is run off PATH at spawn.
fn claude_unresolved(bin: &str, on_path: impl Fn(&str) -> bool) -> Option<String> {
    let path = std::path::Path::new(bin);
    if path.is_absolute() {
        return (!runner_platform::exe::is_runnable(path)).then(|| {
            format!(
                "this daemon resolved `claude` to {bin} when it started, and no runnable file stands there now: every pane it starts fails to launch its agent. Reinstall Claude Code there, or restart the runner service so it resolves `claude` again"
            )
        });
    }
    (!on_path(bin)).then(|| {
        format!(
            "no `{bin}` resolves on this daemon's PATH or in the usual install directories: every pane it starts fails to launch its agent. Install Claude Code, or put its directory on the runner service's PATH, and restart the runner service"
        )
    })
}

/// The directory of the binary serving this daemon, which a pane's `forge-runner` has to resolve
/// to. A pane inherits a PATH this daemon did not choose, and on a box running two runners (a
/// prod and a dev one under different config dirs) the first `forge-runner` on it is whichever
/// was installed to `~/.local/bin`, so every `forge-runner api|run|gate` a skill or a nudge has
/// the agent type would reach the other box's build.
fn own_dir(project_slug: &str) -> Option<std::path::PathBuf> {
    match runner_platform::exe::own() {
        Ok(exe) => exe.path.parent().map(std::path::Path::to_path_buf),
        Err(e) => {
            let reached = runner_platform::exe::on_path("forge-runner")
                .map(|p| p.display().to_string())
                .unwrap_or_else(|| "nothing".into());
            tracing::error!(
                "[terminal] a pane for {project_slug} is starting and {e}: its `forge-runner` resolves on the inherited PATH to {reached}, which may not be the build serving this daemon"
            );
            None
        }
    }
}

/// The binaries a pane's plugin hooks are run with. A pane inherits the tmux
/// server's environment, and the server is started by `systemd-run --user`,
/// whose PATH holds none of a user's install directories.
const PANE_BINARIES: [&str; 1] = ["node"];

/// The PATH a pane is started with, and the pane binaries it still cannot
/// reach.
#[derive(Debug, PartialEq, Eq)]
struct PanePath {
    path: Option<String>,
    missing: Vec<&'static str>,
}

fn claude_dir() -> Option<std::path::PathBuf> {
    let bin = std::path::Path::new(runner_platform::process::resolve_claude_bin());
    bin.is_absolute()
        .then(|| bin.parent().map(std::path::Path::to_path_buf))
        .flatten()
}

/// This daemon's PATH, with the directory of each pane binary it lacks put in
/// front where one is found beside `claude` or in a usual install directory,
/// and the serving binary's own directory in front of all of it.
fn pane_path(
    daemon_path: Option<std::ffi::OsString>,
    home: Option<std::path::PathBuf>,
    claude_dir: Option<std::path::PathBuf>,
    own_dir: Option<std::path::PathBuf>,
) -> PanePath {
    let mut dirs: Vec<std::path::PathBuf> = daemon_path
        .as_deref()
        .map(|p| std::env::split_paths(p).collect())
        .unwrap_or_default();
    let mut fallbacks: Vec<std::path::PathBuf> = claude_dir.into_iter().collect();
    if let Some(home) = home.as_deref() {
        fallbacks.push(home.join(".local/bin"));
        fallbacks.push(home.join(".volta/bin"));
        fallbacks.push(home.join(".bun/bin"));
        if let Ok(entries) = std::fs::read_dir(home.join(".nvm/versions/node")) {
            let mut versions: Vec<std::path::PathBuf> = entries
                .filter_map(|e| e.ok().map(|e| e.path().join("bin")))
                .collect();
            versions.sort();
            fallbacks.extend(versions.into_iter().rev());
        }
    }
    fallbacks.push("/usr/local/bin".into());
    fallbacks.push("/usr/bin".into());
    let mut missing = Vec::new();
    for name in PANE_BINARIES {
        if dirs.iter().any(|d| runs_in(d, name)) {
            continue;
        }
        match fallbacks.iter().find(|d| runs_in(d, name)) {
            Some(dir) => dirs.insert(0, dir.clone()),
            None => missing.push(name),
        }
    }
    if let Some(own) = own_dir {
        dirs.retain(|d| d != &own);
        dirs.insert(0, own);
    }
    let path = (!dirs.is_empty())
        .then(|| std::env::join_paths(&dirs).ok())
        .flatten()
        .map(|p| p.to_string_lossy().into_owned());
    PanePath { path, missing }
}

/// Whether `dir` holds a runnable `name`, under the name Windows gives it too.
fn runs_in(dir: &std::path::Path, name: &str) -> bool {
    runner_platform::exe::is_runnable(&dir.join(name))
        || (cfg!(windows) && runner_platform::exe::is_runnable(&dir.join(format!("{name}.exe"))))
}

/// Claude Code's switch for prompt suggestions (2.1.319 reads it before its `promptSuggestionEnabled`
/// setting, and takes `false` as off). A suggestion is drawn as dim ghost text in an empty composer
/// and Enter there sends it, so a pane this box types into and presses Enter at would act on an
/// instruction the model invented; and a capture without its escapes reads the ghost as typed text,
/// refusing every wake (ISS-1081 round 2). Every pane is started with suggestions off.
pub const PROMPT_SUGGESTION_VAR: &str = "CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION";

// A pane's `forge-runner hook|gate|run|api` finds its daemon through `daemon_dir`, this
// daemon's config dir. The session server's unit inherits none of this process's environment, so
// a daemon serving a config dir of its own names it or its panes reach the box's default daemon
// (ISS-10). It is named by the runner's own variable, never as `XDG_CONFIG_HOME`: that would move
// every other tool the agent runs onto this daemon's directory and hide the user's configs
// (ISS-574). It is a location; the credentials beside it are not handed.
pub(super) fn pane_env_from(
    var: impl Fn(&str) -> Option<std::ffi::OsString>,
    daemon_dir: Option<&std::path::Path>,
) -> Vec<(String, String)> {
    let mut env = vec![(PROMPT_SUGGESTION_VAR.to_string(), "false".to_string())];
    if let Some(v) =
        runner_platform::process::mcp_tool_timeout_default(var("MCP_TOOL_TIMEOUT").as_deref())
    {
        env.push(("MCP_TOOL_TIMEOUT".into(), v.into()));
    }
    if let Some(dir) = daemon_dir {
        env.push((
            runner_platform::config::CONFIG_DIR_ENV.into(),
            dir.to_string_lossy().into_owned(),
        ));
    }
    env
}

#[cfg(test)]
mod tests {
    use super::{claude_unresolved, pane_env_from, pane_path};
    use runner_platform::config::CONFIG_DIR_ENV;
    use std::path::{Path, PathBuf};

    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Self {
            Self(std::env::temp_dir().join(format!("forge-pane-path-{}", uuid::Uuid::new_v4())))
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn runnable(dir: &Path, name: &str) {
        std::fs::create_dir_all(dir).unwrap();
        let file = dir.join(name);
        std::fs::write(&file, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    fn first_runnable(path: &str, name: &str) -> Option<PathBuf> {
        std::env::split_paths(path)
            .map(|d| d.join(name))
            .find(|f| runner_platform::exe::is_runnable(f))
    }

    #[test]
    fn a_pane_resolves_forge_runner_to_the_daemon_binary_ahead_of_an_earlier_one_on_path() {
        let root = Scratch::new();
        let other = root.0.join("local-bin");
        let own = root.0.join("dev-runner-bin");
        runnable(&other, "forge-runner");
        runnable(&other, "node");
        runnable(&own, "forge-runner");
        let inherited = std::env::join_paths([&other, &own]).unwrap();

        let found = pane_path(Some(inherited), None, None, Some(own.clone()));
        let path = found.path.expect("a pane PATH");

        assert_eq!(
            first_runnable(&path, "forge-runner"),
            Some(own.join("forge-runner")),
            "pane PATH {path} resolves forge-runner to another box's build"
        );
        assert_eq!(
            std::env::split_paths(&path).filter(|d| d == &own).count(),
            1,
            "the daemon's directory is named once, not appended beside where it already stood: {path}"
        );
        assert!(found.missing.is_empty());
    }

    #[test]
    fn two_daemons_on_one_box_each_hand_their_panes_their_own_binary() {
        let root = Scratch::new();
        let prod = root.0.join("prod");
        let dev = root.0.join("dev");
        runnable(&prod, "forge-runner");
        runnable(&dev, "forge-runner");
        let inherited = std::env::join_paths([&prod, &dev]).unwrap();

        for own in [&prod, &dev] {
            let path = pane_path(Some(inherited.clone()), None, None, Some(own.clone()))
                .path
                .unwrap();
            assert_eq!(
                first_runnable(&path, "forge-runner"),
                Some(own.join("forge-runner"))
            );
        }
    }

    #[test]
    fn a_daemon_that_cannot_name_itself_leaves_the_inherited_order() {
        let root = Scratch::new();
        let other = root.0.join("local-bin");
        runnable(&other, "forge-runner");
        runnable(&other, "node");
        let inherited = std::env::join_paths([&other]).unwrap();

        let path = pane_path(Some(inherited), None, None, None).path.unwrap();
        assert_eq!(std::env::split_paths(&path).next(), Some(other));
    }

    #[test]
    fn a_claude_that_no_longer_runs_or_never_resolved_is_named_missing() {
        let root = Scratch::new();
        let gone = root.0.join("bin").join("claude");
        let why = claude_unresolved(gone.to_str().unwrap(), |_| true)
            .expect("a claude deleted after the daemon resolved it read as runnable");
        assert!(why.contains(gone.to_str().unwrap()), "{why}");
        assert!(claude_unresolved("claude", |_| false).is_some());
        assert_eq!(claude_unresolved("claude", |_| true), None);
        runnable(&root.0.join("bin"), "claude");
        assert_eq!(claude_unresolved(gone.to_str().unwrap(), |_| false), None);
    }

    #[test]
    fn a_node_found_nowhere_is_missing_and_one_beside_claude_is_not() {
        let root = Scratch::new();
        let empty = root.0.join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        let path = std::env::join_paths([&empty]).unwrap();
        let none = pane_path(Some(path.clone()), Some(root.0.clone()), None, None);
        if !runner_platform::exe::is_runnable(std::path::Path::new("/usr/bin/node"))
            && !runner_platform::exe::is_runnable(std::path::Path::new("/usr/local/bin/node"))
        {
            assert_eq!(none.missing, vec!["node"]);
        }
        let claude = root.0.join("claude-bin");
        runnable(&claude, "node");
        let found = pane_path(Some(path), Some(root.0.clone()), Some(claude), None);
        assert!(found.missing.is_empty());
    }

    #[test]
    fn a_detail_is_clipped_to_the_wire_bound_on_a_character() {
        let long = "\u{e9}".repeat(runner_proto::binaries::DETAIL_UNITS + 5);
        let m = runner_proto::binaries::Missing::new("node", long);
        assert_eq!(
            m.detail.encode_utf16().count(),
            runner_proto::binaries::DETAIL_UNITS
        );
    }

    #[test]
    fn the_live_pane_env_leads_with_this_process_directory() {
        let dir = runner_platform::exe::own()
            .unwrap()
            .path
            .parent()
            .unwrap()
            .to_path_buf();
        let env = super::pane_env("p", "s");
        let path = env
            .iter()
            .find(|(k, _)| k == "PATH")
            .map(|(_, v)| v.clone())
            .unwrap_or_default();
        assert_eq!(
            std::env::split_paths(&path).next(),
            Some(dir),
            "pane PATH {path}"
        );
    }

    /// The environment a daemon serving its own config dir runs under: the user's manager put
    /// `XDG_CONFIG_HOME` there for the daemon's unit, and a fabricated credential stands in
    /// every variable a careless builder might copy into a pane.
    fn daemon_var(k: &str) -> Option<std::ffi::OsString> {
        match k {
            "XDG_CONFIG_HOME" => Some("/home/u/.forge-dev-runner/xdg".into()),
            "FORGE_PAT" | "FORGE_RUNNER_TOKEN" | "FORGE_TOKEN" => Some(PLANTED_TOKEN.into()),
            _ => None,
        }
    }

    const PLANTED_TOKEN: &str = "fpat_PLANTEDsecretPLANTEDsecret0123456789";
    const DAEMON_DIR: &str = "/home/u/.forge-dev-runner/xdg/forge-runner";

    #[test]
    fn a_pane_keeps_the_users_xdg_config_home_rather_than_the_daemons() {
        let env = pane_env_from(daemon_var, Some(Path::new(DAEMON_DIR)));
        let handed: Vec<&(String, String)> =
            env.iter().filter(|(k, _)| k == "XDG_CONFIG_HOME").collect();
        assert!(
            handed.is_empty(),
            "a pane was handed the daemon's XDG_CONFIG_HOME {handed:?}: every XDG tool in it (vi-natural among them) reads the daemon's directory instead of the user's"
        );
    }

    #[test]
    fn every_pane_starts_with_claude_codes_prompt_suggestions_off() {
        for dir in [None, Some(Path::new(DAEMON_DIR))] {
            let env = pane_env_from(daemon_var, dir);
            let set: Vec<&str> = env
                .iter()
                .filter(|(k, _)| k == super::PROMPT_SUGGESTION_VAR)
                .map(|(_, v)| v.as_str())
                .collect();
            assert_eq!(set, vec!["false"], "{env:?}");
        }
        let args = super::super::new_session_args(
            "forge-master-p",
            Path::new("/r"),
            &["claude".into()],
            &pane_env_from(daemon_var, None),
        );
        assert!(
            args.windows(2)
                .any(|w| w[0] == "-e" && w[1] == "CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false"),
            "the launch does not carry it: {args:?}"
        );
    }

    #[test]
    fn a_pane_names_its_daemon_by_the_runner_variable_and_carries_no_credential() {
        let env = pane_env_from(daemon_var, Some(Path::new(DAEMON_DIR)));
        let named: Vec<&str> = env
            .iter()
            .filter(|(k, _)| k == CONFIG_DIR_ENV)
            .map(|(_, v)| v.as_str())
            .collect();
        assert_eq!(
            named,
            vec![DAEMON_DIR],
            "a pane's forge-runner cannot find its daemon: {CONFIG_DIR_ENV} not handed in {env:?}"
        );
        for (k, v) in &env {
            assert!(
                !v.contains(PLANTED_TOKEN) && !k.contains("TOKEN") && !k.contains("PAT"),
                "the pane env carries a credential in {k}"
            );
        }
    }

    #[test]
    fn a_pane_carries_its_own_projects_checkout_credential_and_no_other() {
        let root = Scratch::new();
        let daemon = root.0.join("xdg/forge-runner");
        for id in ["forge-id", "mail-id"] {
            let file = crate::mcp::config::cli_borrow_path_in(&daemon, id);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, "{}").unwrap();
        }
        let named = |id: &str, slug: &str, dir: Option<&Path>| {
            super::checkout_credential(dir, id, slug).map(|(k, v)| {
                assert_eq!(k, crate::mcp::config::CLI_BORROW_VAR);
                PathBuf::from(v)
            })
        };
        assert_eq!(
            named("mail-id", "sidcorp-mail", Some(&daemon)),
            Some(crate::mcp::config::cli_borrow_path_in(&daemon, "mail-id"))
        );
        assert_eq!(named("adminhub-id", "adminhub-fe", Some(&daemon)), None);
        assert_eq!(named("mail-id", "sidcorp-mail", None), None);
    }

    /// A box provisioned galewshot while its slug was `catalo`: config.toml binds `catalo` with the
    /// project's id, and the credential sits under `master/catalo/`. The project now carries the
    /// slug `galewshot`, which is what core hands every pane.
    fn renamed_box(root: &Path) -> PathBuf {
        let daemon = root.join("xdg/forge-runner");
        std::fs::create_dir_all(&daemon).unwrap();
        std::fs::write(
            daemon.join("config.toml"),
            format!(
                "[bindings.catalo]\nrepo_path = \"{}\"\nproject_id = \"{RENAMED_ID}\"\n",
                root.join("gone/catalo").display()
            ),
        )
        .unwrap();
        let old = daemon.join("master/catalo/forge-cli.json");
        std::fs::create_dir_all(old.parent().unwrap()).unwrap();
        std::fs::write(&old, r#"{"url":"https://core","token":"t"}"#).unwrap();
        daemon
    }

    const RENAMED_ID: &str = "73a4de31-0000-4000-8000-000000000001";

    fn borrowed(env: &[(String, String)]) -> Option<PathBuf> {
        env.iter()
            .find(|(k, _)| k == crate::mcp::config::CLI_BORROW_VAR)
            .map(|(_, v)| PathBuf::from(v))
    }

    #[test]
    fn a_pane_for_a_renamed_project_carries_the_credential_its_old_slug_was_provisioned_with() {
        let root = Scratch::new();
        let daemon = renamed_box(&root.0);
        let (env, _) = super::pane_env_in(RENAMED_ID, "galewshot", Some(&daemon));
        let path = borrowed(&env).unwrap_or_else(|| {
            panic!(
                "a pane for galewshot (renamed from catalo) starts with no {}: its CLI falls back to the box's stored PAT",
                crate::mcp::config::CLI_BORROW_VAR
            )
        });
        assert!(path.is_file(), "{} names no file", path.display());
    }

    #[test]
    fn a_daemon_that_resolves_no_config_dir_hands_no_runner_variable() {
        let env = pane_env_from(daemon_var, None);
        assert!(env
            .iter()
            .all(|(k, _)| k != CONFIG_DIR_ENV && k != "XDG_CONFIG_HOME"));
    }
}
