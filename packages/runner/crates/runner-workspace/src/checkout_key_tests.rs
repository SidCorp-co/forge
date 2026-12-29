use super::*;

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

const ID: &str = "73a4de31-0000-4000-8000-000000000001";
const OTHER_ID: &str = "d1bb4907-0000-4000-8000-000000000002";
const CREDENTIAL: &str = r#"{"url":"https://core","token":"t"}"#;

/// A daemon directory where galewshot was provisioned as `catalo`: `[bindings.catalo]` carries its
/// id and names `checkout`, and its credential sits under `master/catalo/`. A second project,
/// `forge`, is bound and provisioned under its own slug and is left alone.
fn renamed_box(checkout: &Path) -> (Scratch, PathBuf) {
    let root = std::env::temp_dir().join(format!("forge-ckey-{}", uuid::Uuid::new_v4().simple()));
    let base = root.join("forge-runner");
    let forge_checkout = root.join("forge");
    std::fs::create_dir_all(&forge_checkout).unwrap();
    std::fs::create_dir_all(&base).unwrap();
    std::fs::write(
        base.join("config.toml"),
        format!(
            "# kept\ncore_url = \"https://core\"\n\n[bindings.catalo]\nrepo_path = \"{}\"\nbranch = \"main\"\nproject_id = \"{ID}\"\n\n[bindings.forge]\nrepo_path = \"{}\"\nproject_id = \"{OTHER_ID}\"\n",
            checkout.display(),
            forge_checkout.display()
        ),
    )
    .unwrap();
    for slug in ["catalo", "forge"] {
        let file = legacy_cli_borrow_path_in(&base, slug);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, CREDENTIAL).unwrap();
    }
    (Scratch(root), base)
}

#[test]
fn a_credential_left_under_the_old_slug_is_found_through_the_binding_carrying_the_id() {
    let (_s, base) = renamed_box(Path::new("/nowhere"));
    assert_eq!(
        locate(&base, ID, "galewshot"),
        Ok(Found::Legacy {
            slug: "catalo".into(),
            path: legacy_cli_borrow_path_in(&base, "catalo"),
        })
    );
    let (at, said) = adopt(&base, ID, locate(&base, ID, "galewshot").unwrap());
    assert_eq!(at, cli_borrow_path_in(&base, ID));
    assert_eq!(std::fs::read_to_string(&at).unwrap(), CREDENTIAL);
    assert!(!legacy_cli_borrow_path_in(&base, "catalo").exists());
    assert!(said.unwrap().contains("catalo"));
    assert_eq!(locate(&base, ID, "galewshot"), Ok(Found::ById(at)));
}

#[test]
fn an_unbound_project_with_no_credential_says_which_binding_and_slug_were_looked_for() {
    let (_s, base) = renamed_box(Path::new("/nowhere"));
    std::fs::remove_file(legacy_cli_borrow_path_in(&base, "catalo")).unwrap();
    let looked = locate(&base, ID, "galewshot").unwrap_err();
    let says = looked.says();
    for want in [
        ID,
        "galewshot",
        "[bindings.catalo]",
        &cli_borrow_path_in(&base, ID).display().to_string(),
        &legacy_cli_borrow_path_in(&base, "galewshot")
            .display()
            .to_string(),
        &legacy_cli_borrow_path_in(&base, "catalo")
            .display()
            .to_string(),
        "stored PAT",
    ] {
        assert!(
            says.contains(want),
            "the journal line names no {want}: {says}"
        );
    }
    let brief = looked.brief();
    for want in [
        "## This pane has no checkout credential",
        "[bindings.catalo]",
        "`galewshot`",
        "FORGE_BORROW_FROM",
        "PAT_PROJECT_OUTSIDE_FENCE",
    ] {
        assert!(brief.contains(want), "the brief names no {want}: {brief}");
    }
    let unbound = locate(&base, "no-such-project", "ghost").unwrap_err();
    assert!(
        unbound
            .says()
            .contains("no binding in config.toml carries project id no-such-project"),
        "{}",
        unbound.says()
    );
}

#[test]
fn a_sweep_rekeys_a_renamed_binding_moves_its_credential_and_names_a_gone_checkout() {
    let root =
        std::env::temp_dir().join(format!("forge-ckey-gone-{}", uuid::Uuid::new_v4().simple()));
    let gone = root.join("projects/catalo");
    let (_s, base) = renamed_box(&gone);
    let followed = follow_renames(&base, &[(ID, "galewshot"), (OTHER_ID, "forge")]);

    let cfg = Config::load_in(&base).unwrap();
    assert!(
        !cfg.bindings.contains_key("catalo"),
        "the old slug's binding survives the sweep: {:?}",
        cfg.bindings.keys().collect::<Vec<_>>()
    );
    let b = &cfg.bindings["galewshot"];
    assert_eq!(b.project_id.as_deref(), Some(ID));
    assert_eq!(b.repo_path, gone);
    assert_eq!(b.branch.as_deref(), Some("main"));
    assert!(cfg.bindings.contains_key("forge"));
    let raw = std::fs::read_to_string(base.join("config.toml")).unwrap();
    assert!(
        raw.contains("# kept"),
        "a key or comment this build does not own was lost: {raw}"
    );

    assert_eq!(
        std::fs::read_to_string(cli_borrow_path_in(&base, ID)).unwrap(),
        CREDENTIAL
    );
    assert!(!legacy_cli_borrow_path_in(&base, "catalo").exists());
    assert!(!base.join("master/galewshot/forge-cli.json").exists());
    assert!(
        cli_borrow_path_in(&base, OTHER_ID).is_file(),
        "an unrenamed project's credential is keyed by id too"
    );
    assert!(!legacy_cli_borrow_path_in(&base, "forge").exists());

    assert!(
        followed
            .changed
            .iter()
            .any(|l| l.contains("[bindings.catalo]") && l.contains("galewshot")),
        "{followed:?}"
    );
    let named: Vec<&String> = followed
        .problems
        .iter()
        .filter(|l| l.contains("[bindings.galewshot]") && l.contains(&gone.display().to_string()))
        .collect();
    assert_eq!(
        named.len(),
        1,
        "the gone checkout is not named: {followed:?}"
    );
    assert_eq!(followed.problems.len(), 1, "{followed:?}");

    let again = follow_renames(&base, &[(ID, "galewshot"), (OTHER_ID, "forge")]);
    assert!(
        again.changed.is_empty(),
        "a second sweep changes again: {again:?}"
    );
}

#[test]
fn a_leftover_is_kept_while_the_id_keyed_copy_does_not_stand() {
    let (_s, base) = renamed_box(Path::new("/nowhere"));
    // the id-keyed directory is a file, so the move fails
    std::fs::create_dir_all(base.join("checkout")).unwrap();
    std::fs::write(base.join("checkout").join(ID), "not a directory").unwrap();
    let followed = follow_renames(&base, &[(ID, "galewshot")]);
    assert!(
        legacy_cli_borrow_path_in(&base, "catalo").is_file(),
        "the only copy of the credential was removed: {followed:?}"
    );
    assert_eq!(
        locate(&base, ID, "galewshot").map(|f| f.path().to_path_buf()),
        Ok(legacy_cli_borrow_path_in(&base, "catalo")),
        "the re-keyed binding no longer leads to the credential left under its old slug"
    );
}
