use super::*;

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("connectors-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }
    fn home(&self) -> ClaudeHome {
        ClaudeHome::under(&self.0.join("claude"))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A Claude config the way this box's looks: connected and auth-pending claude.ai connectors, one
/// user server, and one installed plugin carrying two servers.
fn seeded(s: &Scratch) -> ClaudeHome {
    let home = s.home();
    std::fs::create_dir_all(home.dir.join("plugins")).unwrap();
    std::fs::write(
        &home.json,
        json!({
            "claudeAiMcpEverConnected": ["claude.ai Gmail", "claude.ai Slack"],
            "mcpNeedsAuthNoticed": ["plugin:claude-for-nonprofits:canva", "sidcorp"],
            "mcpServers": {"coview": {"type": "http"}},
            "projects": {"/keep/me": {"hasTrustDialogAccepted": true}},
            "numStartups": 7
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        home.dir.join("mcp-needs-auth-cache.json"),
        json!({"claude.ai Box": {"timestamp": 1}}).to_string(),
    )
    .unwrap();
    let plug = s.0.join("plug");
    std::fs::create_dir_all(plug.join(".claude-plugin")).unwrap();
    std::fs::write(
        plug.join(".mcp.json"),
        json!({"mcpServers": {"slack": {"command": "x"}}}).to_string(),
    )
    .unwrap();
    std::fs::write(
        plug.join(".claude-plugin/plugin.json"),
        json!({"name": "productivity", "mcpServers": {"notion": {"command": "y"}}}).to_string(),
    )
    .unwrap();
    std::fs::write(
        home.dir.join("plugins/installed_plugins.json"),
        json!({"version": 2, "plugins": {"productivity@market": [{"installPath": plug}]}})
            .to_string(),
    )
    .unwrap();
    home
}

fn read_disabled(home: &ClaudeHome, dir: &Path) -> Option<Vec<String>> {
    let v: Value = serde_json::from_slice(&std::fs::read(&home.json).unwrap()).unwrap();
    v["projects"][dir.to_string_lossy().as_ref()][FIELD]
        .as_array()
        .map(|a| a.iter().map(|s| s.as_str().unwrap().to_string()).collect())
}

#[test]
fn the_known_list_joins_claude_ai_connectors_user_servers_and_plugin_servers() {
    let s = Scratch::new();
    let home = seeded(&s);
    assert_eq!(
        known(&home),
        [
            "claude.ai Box",
            "claude.ai Gmail",
            "claude.ai Slack",
            "coview",
            "plugin:claude-for-nonprofits:canva",
            "plugin:productivity:notion",
            "plugin:productivity:slack",
            "sidcorp"
        ]
    );
}

#[test]
fn a_denied_connector_is_written_for_the_checkout_and_nothing_else_is_touched() {
    let s = Scratch::new();
    let home = seeded(&s);
    let checkout = s.0.join("repo");
    std::fs::create_dir_all(&checkout).unwrap();
    let policy = json!({"deny": ["claude.ai Slack", "plugin:*:slack"]});
    let p = place_in(&home, Some(&s.0), "demo", &[&checkout], Some(&policy), None);
    assert_eq!(p.outcome, Ok(true), "{}", p.says("demo"));
    assert_eq!(p.source, Source::Project);
    assert_eq!(
        read_disabled(&home, &checkout).unwrap(),
        ["claude.ai Slack", "plugin:productivity:slack"]
    );
    let v: Value = serde_json::from_slice(&std::fs::read(&home.json).unwrap()).unwrap();
    assert_eq!(v["numStartups"], 7);
    assert_eq!(v["projects"]["/keep/me"]["hasTrustDialogAccepted"], true);
    // placing again with the same policy changes nothing
    let again = place_in(&home, Some(&s.0), "demo", &[&checkout], Some(&policy), None);
    assert_eq!(again.outcome, Ok(false));
    let held = recorded(&s.0, "demo").unwrap();
    assert_eq!(held["source"], "project");
    assert_eq!(
        held["disabled"],
        json!(["claude.ai Slack", "plugin:productivity:slack"])
    );
}

#[test]
fn a_changed_policy_takes_effect_at_the_next_placement() {
    let s = Scratch::new();
    let home = seeded(&s);
    let checkout = s.0.join("repo");
    std::fs::create_dir_all(&checkout).unwrap();
    let first = json!({"deny": ["claude.ai Slack"]});
    place_in(&home, None, "demo", &[&checkout], Some(&first), None);
    let second = json!({"deny": ["claude.ai Box"]});
    let p = place_in(&home, None, "demo", &[&checkout], Some(&second), None);
    assert_eq!(p.outcome, Ok(true));
    assert_eq!(read_disabled(&home, &checkout).unwrap(), ["claude.ai Box"]);
    // and the runner's own policy applies where the project declares none
    let runner = ConnectorPolicy {
        allow: Some(vec!["claude.ai Gmail".into()]),
        deny: None,
    };
    let p = place_in(&home, None, "demo", &[&checkout], None, Some(&runner));
    assert_eq!(p.source, Source::Runner);
    assert!(!read_disabled(&home, &checkout)
        .unwrap()
        .contains(&"claude.ai Gmail".to_string()));
    assert!(read_disabled(&home, &checkout)
        .unwrap()
        .contains(&"claude.ai Slack".to_string()));
}

#[test]
fn the_project_policy_wins_over_the_runner_policy() {
    let s = Scratch::new();
    let home = seeded(&s);
    let checkout = s.0.join("repo");
    std::fs::create_dir_all(&checkout).unwrap();
    let runner = ConnectorPolicy {
        allow: Some(vec!["claude.ai Gmail".into()]),
        deny: None,
    };
    let project = json!({"deny": []});
    let p = place_in(
        &home,
        None,
        "demo",
        &[&checkout],
        Some(&project),
        Some(&runner),
    );
    assert_eq!(p.source, Source::Project);
    assert!(p.disabled.is_empty());
    assert_eq!(read_disabled(&home, &checkout), None);
}

#[test]
fn the_built_in_default_switches_off_what_the_owner_named_and_nothing_he_keeps() {
    let s = Scratch::new();
    let home = seeded(&s);
    let checkout = s.0.join("repo");
    std::fs::create_dir_all(&checkout).unwrap();
    let p = place_in(&home, None, "demo", &[&checkout], None, None);
    assert_eq!(p.source, Source::BuiltIn);
    let off = read_disabled(&home, &checkout).unwrap();
    for gone in [
        "claude.ai Slack",
        "claude.ai Box",
        "plugin:claude-for-nonprofits:canva",
        "plugin:productivity:notion",
        "plugin:productivity:slack",
    ] {
        assert!(off.contains(&gone.to_string()), "{gone} stays on: {off:?}");
    }
    for stays in ["claude.ai Gmail", "sidcorp", "coview"] {
        assert!(
            !off.contains(&stays.to_string()),
            "{stays} went off: {off:?}"
        );
    }
}

#[test]
fn an_unknown_name_or_a_malformed_policy_is_refused_by_name_and_nothing_is_written() {
    let s = Scratch::new();
    let home = seeded(&s);
    let checkout = s.0.join("repo");
    std::fs::create_dir_all(&checkout).unwrap();
    let before = std::fs::read(&home.json).unwrap();
    for (policy, says) in [
        (json!({"deny": ["claude.ai Slak"]}), "claude.ai Slak"),
        (json!({"allow": ["nothing:*"]}), "nothing:*"),
        (json!({"deny": "claude.ai Slack"}), "deny"),
        (json!({}), "neither"),
        (json!({"deny": ["forge"]}), "forge"),
    ] {
        let p = place_in(&home, Some(&s.0), "demo", &[&checkout], Some(&policy), None);
        let why = p.outcome.clone().unwrap_err();
        assert!(why.contains(says), "{policy}: {why}");
        assert!(why.starts_with("project policy"), "{why}");
        assert_eq!(std::fs::read(&home.json).unwrap(), before, "{policy} wrote");
    }
    // a refused project policy is not replaced by the runner's or the default
    let held = recorded(&s.0, "demo").unwrap();
    assert!(held["refused"].is_string());
    // a runner policy naming an unknown connector is refused too
    let runner = ConnectorPolicy {
        allow: None,
        deny: Some(vec!["claude.ai Typo".into()]),
    };
    let p = place_in(&home, None, "demo", &[&checkout], None, Some(&runner));
    assert!(p.outcome.unwrap_err().contains("claude.ai Typo"));
    assert_eq!(std::fs::read(&home.json).unwrap(), before);
}

#[test]
fn a_checkout_is_written_under_its_resolved_path_too() {
    let s = Scratch::new();
    let home = seeded(&s);
    let real = s.0.join("real");
    std::fs::create_dir_all(&real).unwrap();
    let link = s.0.join("link");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&real, &link).unwrap();
    #[cfg(unix)]
    {
        let policy = json!({"deny": ["claude.ai Slack"]});
        place_in(&home, None, "demo", &[&link], Some(&policy), None);
        assert_eq!(read_disabled(&home, &link).unwrap(), ["claude.ai Slack"]);
        let canon = std::fs::canonicalize(&real).unwrap();
        assert_eq!(read_disabled(&home, &canon).unwrap(), ["claude.ai Slack"]);
    }
}

#[test]
fn a_config_file_that_is_not_json_is_refused_not_replaced() {
    let s = Scratch::new();
    let home = seeded(&s);
    std::fs::write(&home.json, "{not json").unwrap();
    let checkout = s.0.join("repo");
    let err = write_disabled(&home.json, &checkout, &["x".into()]).unwrap_err();
    assert!(err.contains("not valid JSON"), "{err}");
    assert_eq!(std::fs::read_to_string(&home.json).unwrap(), "{not json");
}

static ENV: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// `place` as a pane placement calls it: Claude's config dir and this runner's config dir come from
/// the environment, and `config.toml` is read afresh each time.
#[test]
fn an_edit_to_the_runners_config_reaches_the_next_placement_without_a_restart() {
    let _one = ENV.lock().unwrap_or_else(|p| p.into_inner());
    let s = Scratch::new();
    let home = seeded(&s);
    let runner_dir = s.0.join("runner");
    std::fs::create_dir_all(&runner_dir).unwrap();
    let checkout = s.0.join("repo");
    std::fs::create_dir_all(&checkout).unwrap();
    std::env::set_var("CLAUDE_CONFIG_DIR", &home.dir);
    std::env::set_var("FORGE_RUNNER_CONFIG_DIR", &runner_dir);

    let first = place("demo", &[&checkout], None);
    assert!(first.contains("built-in default"), "{first}");
    assert!(read_disabled(&home, &checkout)
        .unwrap()
        .contains(&"claude.ai Slack".to_string()));

    std::fs::write(
        runner_dir.join("config.toml"),
        "[connectors]\ndeny = [\"claude.ai Box\"]\n",
    )
    .unwrap();
    let second = place("demo", &[&checkout], None);
    assert!(second.contains("this runner's policy"), "{second}");
    assert_eq!(read_disabled(&home, &checkout).unwrap(), ["claude.ai Box"]);

    // a project's policy, served by core, wins over the file just written
    let project = json!({"deny": ["claude.ai Slack"]});
    let third = place("demo", &[&checkout], Some(&project));
    assert!(third.contains("the project's policy"), "{third}");
    assert_eq!(
        read_disabled(&home, &checkout).unwrap(),
        ["claude.ai Slack"]
    );

    // a runner policy naming a connector this box lacks is refused, and the checkout keeps its list
    std::fs::write(
        runner_dir.join("config.toml"),
        "[connectors]\ndeny = [\"claude.ai Nope\"]\n",
    )
    .unwrap();
    let fourth = place("demo", &[&checkout], None);
    assert!(
        fourth.contains("REFUSED") && fourth.contains("claude.ai Nope"),
        "{fourth}"
    );
    assert_eq!(
        read_disabled(&home, &checkout).unwrap(),
        ["claude.ai Slack"]
    );

    std::env::remove_var("CLAUDE_CONFIG_DIR");
    std::env::remove_var("FORGE_RUNNER_CONFIG_DIR");
}
