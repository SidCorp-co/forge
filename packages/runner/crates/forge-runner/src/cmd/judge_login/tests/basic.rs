//! ISS-2413 c7 (FB-1914): Orvio's `POST /account/login` takes HTTP Basic and no body; a loopback stand-in.

use super::*;

pub(super) fn respond(line: &str, headers: &str, body: &str) -> Option<String> {
    if !line.starts_with("POST /account/login ") {
        return None;
    }
    use base64::Engine as _;
    let basic = base64::engine::general_purpose::STANDARD.encode(format!("{EMAIL}:{PASSWORD}"));
    if !body.is_empty() {
        return Some(http(
            "400 Bad Request",
            &[],
            r#"{"code":"CREDENTIALS_IN_BODY"}"#,
        ));
    }
    if !headers.contains(&format!("authorization: Basic {basic}")) {
        return Some(http(
            "401 Unauthorized",
            &[],
            r#"{"code":"BASIC_REQUIRED"}"#,
        ));
    }
    let set = vec![format!(
        "set-cookie: orvio_session={COOKIE_JWT}; Path=/; HttpOnly"
    )];
    Some(http("200 OK", &set, &json!({ "token": TOKEN }).to_string()))
}

fn orvio_prod(extra: Value) -> String {
    let mut fields = json!({
        "loginRoute": "/account/login",
        "email": EMAIL,
        "password": PASSWORD,
        "loginAuth": "basic",
    });
    for (k, v) in extra.as_object().cloned().unwrap_or_default() {
        fields[k] = v;
    }
    secret(fields)
}

fn orvio_answer(api: &str, value: &str) -> Value {
    let mut answered = answer(api, value);
    answered["deployment"]["routes"]["api"] = json!(["/api", "/account"]);
    answered
}

#[tokio::test]
async fn a_basic_secret_signs_in_with_the_header_and_no_body() {
    let (api, seen) = stub(Answers::TokenAndCookies).await;
    let root = Scratch::new("basic");
    let (files, session) = login_into(
        &orvio_answer(&api, &orvio_prod(json!({}))),
        &root.0,
        "prod",
        "owner",
    )
    .await
    .expect("the Basic sign-in is made");
    assert!(session.at.path().ends_with("/account/login"), "{session:?}");
    let sent = seen.lock().unwrap().clone();
    let login = sent
        .iter()
        .find(|s| s.line.starts_with("POST /account/login "))
        .expect("the sign-in was sent");
    assert!(login.headers.contains("authorization: Basic "), "{login:?}");
    assert_eq!(login.body, "", "no credential goes in a body");
    for (_, bytes) in files_in(&root.0) {
        assert!(
            !holds(&bytes, PASSWORD),
            "a session file holds the password"
        );
    }
    assert!(files.header.exists());
}

#[tokio::test]
async fn a_basic_secret_is_refused_by_name_where_it_would_send_a_body() {
    let (api, _) = stub(Answers::TokenAndCookies).await;
    for (extra, words) in [
        (
            json!({ "loginBody": { "email": "$account", "password": "$password" } }),
            "`loginAuth`",
        ),
        (
            json!({ "totpSeed": SEED, "totpField": "code" }),
            "`loginAuth`",
        ),
        (json!({ "loginAuth": "digest" }), "`loginAuth` is `basic`"),
    ] {
        let root = Scratch::new("basic-refused");
        let Err(why) = login_into(
            &orvio_answer(&api, &orvio_prod(extra.clone())),
            &root.0,
            "prod",
            "owner",
        )
        .await
        else {
            panic!("{extra} signed in");
        };
        assert!(why.contains(words), "{extra}: {why}");
        assert!(!why.contains(PASSWORD), "{why}");
    }
}

#[tokio::test]
async fn judge_exec_as_an_actor_signs_in_with_basic_and_hands_only_the_session() {
    let (api, seen) = stub(Answers::TokenAndCookies).await;
    let answered = orvio_answer(&api, &orvio_prod(json!({})));
    super::super::exec::handoff_of(
        &answered,
        &Choice::Actor("owner".to_string()),
        &[("SESSION".to_string(), None)],
        false,
        session::Reach { loopback: true },
    )
    .await
    .map(|_| ())
    .expect("judge-exec signs in with Basic");
    let sent = seen.lock().unwrap().clone();
    let login = sent
        .iter()
        .find(|s| s.line.starts_with("POST /account/login "))
        .expect("the sign-in was sent");
    assert_eq!(login.body, "");
}

fn with_profile_sign_in(value: &str) -> Value {
    let mut answered = orvio_answer("unused", value);
    answered["signIn"] =
        json!({ "loginRoute": "/account/login", "email": EMAIL, "loginAuth": "basic" });
    answered
}

#[tokio::test]
async fn a_bare_password_signs_in_where_the_profile_holds_the_route_and_email() {
    let (api, seen) = stub(Answers::TokenAndCookies).await;
    let mut answered = with_profile_sign_in(PASSWORD);
    answered["deployment"]["services"]["api"] = json!(api);
    let root = Scratch::new("bare");
    login_into(&answered, &root.0, "prod", "owner")
        .await
        .expect("the bare password signs in with the profile's route and email");
    let sent = seen.lock().unwrap().clone();
    let login = sent
        .iter()
        .find(|s| s.line.starts_with("POST /account/login "))
        .expect("the sign-in was sent");
    assert_eq!(login.body, "");
    super::super::exec::handoff_of(
        &answered,
        &Choice::Actor("owner".to_string()),
        &[("SESSION".to_string(), None)],
        false,
        session::Reach { loopback: true },
    )
    .await
    .map(|_| ())
    .expect("judge-exec signs in with the bare password too");
}

#[tokio::test]
async fn a_bare_password_with_no_profile_sign_in_is_refused_naming_the_shapes() {
    let (api, _) = stub(Answers::TokenAndCookies).await;
    let root = Scratch::new("bare-refused");
    let Err(why) = login_into(&orvio_answer(&api, PASSWORD), &root.0, "prod", "owner").await else {
        panic!("a bare password signed in with nothing to say where");
    };
    assert!(why.contains("`signIn`"), "{why}");
    assert!(!why.contains(PASSWORD), "{why}");
}
