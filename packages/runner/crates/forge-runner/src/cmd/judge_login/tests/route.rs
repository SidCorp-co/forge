//! A secret naming `loginUrl` and no `loginRoute` signs in at that URL's path (ISS-2275).

use super::*;

#[tokio::test]
async fn a_secret_with_a_login_url_and_no_login_route_signs_in_at_its_path() {
    let (api, seen) = stub(Answers::TokenAndCookies).await;
    let root = Scratch::new("login-url");
    let with = |url: &str| {
        answer(
            &api,
            &secret(json!({ "loginUrl": url, "email": EMAIL, "password": PASSWORD })),
        )
    };
    login_into(
        &with("https://elsewhere.forge.test/api/auth/local?next=/x"),
        &root.0.join("path"),
        "dev",
        "member",
    )
    .await
    .unwrap_or_else(|e| panic!("loginUrl path: {e}"));
    let sent = seen.lock().unwrap().clone();
    assert!(
        sent[0].line.starts_with("POST /api/auth/local "),
        "{sent:?}"
    );

    // a page that is no sign-in route: the refusal names the field used and how to set the other
    let err = login_into(
        &with("/api/sign-in-page"),
        &root.0.join("page"),
        "dev",
        "member",
    )
    .await
    .unwrap_err();
    assert!(err.contains("404"), "{err}");
    assert!(
        err.contains("path of the secret's `loginUrl`") && err.contains(r#"{"set":{"loginRoute""#),
        "{err}"
    );
    assert!(!err.contains(PASSWORD) && !err.contains(EMAIL), "{err}");

    let err = login_into(
        &with("https://web.forge.test/"),
        &root.0.join("bare"),
        "dev",
        "member",
    )
    .await
    .unwrap_err();
    assert!(err.contains("names no sign-in route"), "{err}");
}
