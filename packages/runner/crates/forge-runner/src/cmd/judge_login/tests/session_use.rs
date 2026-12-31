//! The written session in use: the header file sent as curl sends it, a declared CSRF pair or
//! answered token passing a protected write, and `judge exec` handing a command the session.

use super::*;

/// The status `GET <base>/api/me` got: from curl, or on a box with none the header sent as it sends it.
async fn get_me_with(header: &Path, base: &str) -> String {
    let url = format!("{base}/api/me");
    if which::which("curl").is_ok() {
        let out = tokio::process::Command::new("curl")
            .args(["-sS", "-o"])
            .arg(header.with_extension("out"))
            .args(["-w", "%{http_code}", "-H"])
            .arg(format!("@{}", header.display()))
            .arg(&url)
            .output()
            .await
            .unwrap();
        return String::from_utf8_lossy(&out.stdout).to_string();
    }
    let text = std::fs::read_to_string(header).unwrap();
    let (name, value) = text.trim_end().split_once(": ").unwrap();
    reqwest::Client::new()
        .get(&url)
        .header(name, value)
        .send()
        .await
        .unwrap()
        .status()
        .as_u16()
        .to_string()
}

#[tokio::test]
async fn the_header_file_reaches_the_api_as_curl_sends_it() {
    let (api, _) = stub(Answers::TokenAndCookies).await;
    let root = Scratch::new("header");
    let dir = root.0.join(format!("forge-judge-{RUN}"));
    let (files, _) = login_into(&answer(&api, &forge_secret()), &dir, "dev", "member")
        .await
        .unwrap();
    // the API answers what curl sends from the file, and the file is that one header line
    assert_eq!(get_me_with(&files.header, &api).await, "200");
    assert_eq!(
        std::fs::read_to_string(&files.header).unwrap(),
        format!("Authorization: Bearer {TOKEN}\n")
    );

    // a sign-in answering no token hands the cookies it set as one `Cookie:` line instead
    let (cookies_only, _) = stub(Answers::CookiesOnly).await;
    let dir = root.0.join("cookies");
    let (files, _) = login_into(
        &answer(&cookies_only, &forge_secret()),
        &dir,
        "dev",
        "member",
    )
    .await
    .unwrap();
    assert_eq!(
        std::fs::read_to_string(&files.header).unwrap(),
        format!("Cookie: forge_auth={COOKIE_JWT}; forge_refresh={REFRESH}\n")
    );
    assert_eq!(get_me_with(&files.header, &cookies_only).await, "200");
}

async fn post_with(header: &Path, url: &str) -> u16 {
    let mut req = reqwest::Client::new().post(url);
    for l in std::fs::read_to_string(header).unwrap().lines() {
        let (name, value) = l.split_once(": ").unwrap();
        req = req.header(name, value);
    }
    req.send().await.unwrap().status().as_u16()
}

#[tokio::test]
async fn a_declared_csrf_pair_lets_a_protected_write_pass_with_no_copying() {
    let (api, _) = stub(Answers::CookiesOnly).await;
    let root = Scratch::new("csrf");
    let gw = secret(json!({ "loginRoute": "/api/gw/login", "email": EMAIL, "password": PASSWORD }));
    let mut answered = answer(&api, &gw);
    answered["csrf"] = json!({ "cookie": "gw_csrf", "header": "X-CSRF-Token" });
    let dir = root.0.join("declared");
    let (files, _) = login_into(&answered, &dir, "dev", "member").await.unwrap();
    let text = std::fs::read_to_string(&files.header).unwrap();
    assert!(text.ends_with(&format!("X-CSRF-Token: {CSRF}\n")), "{text}");
    assert_eq!(
        post_with(&files.header, &format!("{api}/api/gw/write")).await,
        200
    );

    let bare = root.0.join("bare.header");
    std::fs::write(&bare, text.lines().next().unwrap()).unwrap();
    assert_eq!(post_with(&bare, &format!("{api}/api/gw/write")).await, 403);

    answered["csrf"] = json!({ "cookie": "xsrf_token", "header": "X-XSRF-Token" });
    let none = root.0.join("undeclared-cookie");
    let refused = login_into(&answered, &none, "dev", "member")
        .await
        .unwrap_err();
    assert!(
        refused.contains("declares CSRF cookie `xsrf_token`"),
        "{refused}"
    );
    assert!(!refused.contains(CSRF) && !none.exists(), "{refused}");
}

#[tokio::test]
async fn a_secret_declaring_totp_and_csrf_signs_in_and_its_session_writes() {
    let (api, _) = stub(Answers::CookiesOnly).await;
    let root = Scratch::new("mfa");
    let base = json!({ "loginRoute": "/api/mfa/login", "email": EMAIL, "password": PASSWORD });
    let mut declared = base.clone();
    declared["totpSeed"] = json!(SEED);
    declared["totpField"] = json!("code");
    declared["csrf"] =
        json!({ "route": "/api/mfa/csrf", "cookie": "XSRF-TOKEN", "header": "X-XSRF-TOKEN" });
    let dir = root.0.join("declared");
    let (files, _) = login_into(
        &answer(&api, &secret(declared.clone())),
        &dir,
        "dev",
        "member",
    )
    .await
    .unwrap();
    assert_eq!(
        post_with(&files.header, &format!("{api}/api/mfa/write")).await,
        200
    );
    let text = std::fs::read_to_string(&files.header).unwrap();
    assert!(!text.contains(SEED), "{text}");

    for (gone, said) in [("csrf", "419"), ("totpSeed", "401")] {
        let mut without = declared.clone();
        without.as_object_mut().unwrap().remove(gone);
        if gone == "totpSeed" {
            without.as_object_mut().unwrap().remove("totpField");
        }
        let none = root.0.join(gone);
        let refused = login_into(&answer(&api, &secret(without)), &none, "dev", "member")
            .await
            .unwrap_err();
        assert!(refused.contains(said) && !none.exists(), "{refused}");
        assert!(
            !refused.contains(SEED) && !refused.contains(PASSWORD),
            "{refused}"
        );
    }
}

#[tokio::test]
async fn judge_exec_hands_a_command_the_session_and_prints_no_part_of_it() {
    let (api, _) = stub(Answers::TokenAndCookies).await;
    let handoff = exec::handoff_of(
        &answer(&api, &forge_secret()),
        &Choice::Actor("member".into()),
        &exec::as_vars(&["SIDDESK_TOKEN=token".to_string()]).unwrap(),
        false,
        session::Reach { loopback: true },
    )
    .await
    .unwrap();
    let script = format!(
        r#"test "$SIDDESK_TOKEN" = "$FORGE_SESSION_TOKEN" || exit 9
        curl -sv -H "$FORGE_SESSION_HEADER" "{api}/api/me"; env; env >&2"#
    );
    let command = ["sh", "-c", script.as_str()].map(str::to_string);
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let code = exec::spawn(&command, handoff, &mut out, &mut err)
        .await
        .unwrap();
    assert_eq!(code, 0);
    assert!(
        holds(&out, r#"{"email":"seen"}"#),
        "not signed in as the actor"
    );
    for (i, planted) in [PASSWORD, TOKEN, COOKIE_JWT, REFRESH]
        .into_iter()
        .enumerate()
    {
        assert!(!holds(&out, planted), "planted value {i} reached stdout");
        assert!(!holds(&err, planted), "planted value {i} reached stderr");
    }
}

#[tokio::test]
async fn a_csrf_token_the_sign_in_answers_is_sent_as_the_declared_header() {
    let (api, _) = stub(Answers::CookiesOnly).await;
    let root = Scratch::new("gwork");
    let mut declared =
        json!({ "loginRoute": "/api/gwork/login", "email": EMAIL, "password": PASSWORD });
    let none = root.0.join("undeclared");
    let (files, bare) = login_into(
        &answer(&api, &secret(declared.clone())),
        &none,
        "dev",
        "member",
    )
    .await
    .unwrap();
    let rpc = format!("{api}/api/gwork/rpc");
    assert_eq!(post_with(&files.header, &rpc).await, 401);
    let told = crate::cmd::judge_login::session::csrf_hint(&bare).unwrap_or_default();
    assert!(
        told.contains(r#""csrf":{"header":"#) && told.contains("`/data/csrfToken`"),
        "{told}"
    );
    assert!(!told.contains(CSRF), "{told}");

    declared["csrf"] = json!({ "header": "X-CSRF-Token", "tokenPath": "/data/csrfToken" });
    let dir = root.0.join("declared");
    let (files, signed) = login_into(&answer(&api, &secret(declared)), &dir, "dev", "member")
        .await
        .unwrap();
    assert_eq!(post_with(&files.header, &rpc).await, 200);
    assert_eq!(crate::cmd::judge_login::session::csrf_hint(&signed), None);
    assert!(crate::cmd::judge_login::session::values_of(&signed)
        .iter()
        .any(|v| v == CSRF));
    let state = std::fs::read_to_string(&files.state).unwrap();
    assert!(state.contains("gwork_session"), "{state}");
}
