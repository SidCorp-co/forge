//! `judge-check`: each client signs in and makes one authenticated request (ISS-2284 c40).

use super::super::check::{check_actor, said};
use super::super::session::Reach;
use super::*;

const LOOPBACK: Reach = Reach { loopback: true };

fn with_check(api: &str, value: &str, route: Option<&str>) -> Value {
    let mut a = answer(api, value);
    if let Some(r) = route {
        a["check"] = json!({ "route": r });
    }
    a
}

#[tokio::test]
async fn every_client_signs_in_and_makes_an_authenticated_request() {
    let (api, seen) = stub(Answers::TokenAndCookies).await;
    let root = Scratch::new("check-pass");
    let proofs = check_actor(
        &with_check(&api, &forge_secret(), Some("/api/me")),
        &root.0.join("a"),
        "dev",
        "member",
        LOOPBACK,
    )
    .await;
    let rows = vec![("dev".to_string(), "member".to_string(), proofs)];
    let (text, ok) = said(&rows);
    assert!(ok, "{text}");
    assert!(
        text.contains("pass dev/member api: GET /api/me answered 200"),
        "{text}"
    );
    assert!(
        text.contains("pass dev/member browser: GET /api/me answered 200"),
        "{text}"
    );
    assert!(!text.contains(TOKEN) && !text.contains(COOKIE_JWT) && !text.contains(PASSWORD));
    let sent = seen.lock().unwrap().clone();
    let browser = sent
        .iter()
        .rev()
        .find(|s| s.line.starts_with("GET /api/me "))
        .unwrap();
    assert!(
        browser.headers.contains("origin: https://web.forge.test"),
        "{browser:?}"
    );
}

#[tokio::test]
async fn one_client_refused_fails_the_check_though_the_other_passes() {
    let (api, _) = stub(Answers::TokenAndCookies).await;
    let root = Scratch::new("check-one");
    let proofs = check_actor(
        &with_check(&api, &forge_secret(), Some("GET /api/bearer-only")),
        &root.0.join("a"),
        "dev",
        "member",
        LOOPBACK,
    )
    .await;
    let (text, ok) = said(&[("dev".to_string(), "member".to_string(), proofs)]);
    assert!(!ok, "{text}");
    assert!(text.contains("pass dev/member api"), "{text}");
    assert!(
        text.contains("FAIL dev/member browser: GET /api/bearer-only was refused 401"),
        "{text}"
    );
}

#[tokio::test]
async fn a_refused_sign_in_or_no_check_route_fails_every_client() {
    let (api, _) = stub(Answers::TokenAndCookies).await;
    let root = Scratch::new("check-refused");
    let wrong =
        secret(json!({ "loginRoute": "/api/auth/local", "email": EMAIL, "password": "nope-1A!" }));
    let refused = check_actor(
        &with_check(&api, &wrong, Some("/api/me")),
        &root.0.join("a"),
        "dev",
        "member",
        LOOPBACK,
    )
    .await;
    let unproven = check_actor(
        &with_check(&api, &forge_secret(), None),
        &root.0.join("b"),
        "dev",
        "member",
        LOOPBACK,
    )
    .await;
    for (proofs, why) in [
        (refused, "the sign-in was refused"),
        (unproven, "declares no `check.route`"),
    ] {
        let (text, ok) = said(&[("dev".to_string(), "member".to_string(), proofs)]);
        assert!(!ok, "{text}");
        assert_eq!(text.matches(why).count(), 2, "{text}");
    }
    assert!(!said(&[]).1, "an empty check passed");
}
