//! The Origin a sign-in is sent with: the secret's `signInOrigin`, else the judged environment's
//! web origin, and what a refusal of it says (ISS-1576, ISS-1967, ISS-2221).

use super::*;

#[tokio::test]
async fn a_sign_in_origin_is_sent_as_the_logins_origin_and_a_login_without_it_is_refused() {
    let (api, seen) = stub(Answers::TokenAndCookies).await;
    let root = Scratch::new("sign-in-origin");
    let guarded = |extra: Value| {
        let mut o =
            json!({ "loginRoute": "/api/guarded/login", "email": EMAIL, "password": PASSWORD });
        o.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        answer(&api, &secret(o))
    };
    let at = |url: Option<&str>, extra: Value| {
        let mut a = guarded(extra);
        match url {
            Some(u) => a["deployment"]["url"] = json!(u),
            None => {
                a["deployment"].as_object_mut().unwrap().remove("url");
            }
        }
        a
    };
    let refused = |a: Value, dir: &str| {
        let dir = root.0.join(dir);
        async move { login_into(&a, &dir, "dev", "member").await.unwrap_err() }
    };

    // neither names an origin: none is sent, and the refusal says where one is set
    let err = refused(at(None, json!({})), "bare").await;
    assert!(
        err.contains("403") && err.contains("UNTRUSTED_ORIGIN"),
        "{err}"
    );
    assert!(err.contains("carried no Origin"), "{err}");
    assert!(
        err.contains("`signInOrigin` is a key") && err.contains("env.manage"),
        "{err}"
    );

    // the environment's origin is refused: it is named as sent, from the environment
    let err = refused(at(Some("https://other.forge.test/app"), json!({})), "env").await;
    assert!(
        err.contains("the environment's origin https://other.forge.test was sent"),
        "{err}"
    );
    assert!(err.contains("env.manage"), "{err}");

    let err = refused(
        at(None, json!({ "signInOrigin": "https://other.forge.test" })),
        "own",
    )
    .await;
    assert!(
        err.contains("the secret's `signInOrigin` https://other.forge.test was sent"),
        "{err}"
    );

    // no signInOrigin: the judged environment's own web origin signs in
    login_into(
        &at(Some("https://web.forge.test/app"), json!({})),
        &root.0.join("from-env"),
        "dev",
        "member",
    )
    .await
    .unwrap_or_else(|e| panic!("environment origin: {e}"));

    let named = at(
        Some("https://other.forge.test"),
        json!({ "signInOrigin": "https://web.forge.test" }),
    );
    login_into(&named, &root.0.join("named"), "dev", "member")
        .await
        .unwrap_or_else(|e| panic!("named: {e}"));
    let sent = seen.lock().unwrap().clone();
    assert!(!sent[0].headers.contains("origin:"), "{sent:?}");
    for i in [3, 4] {
        assert!(
            sent[i].headers.contains("origin: https://web.forge.test"),
            "{sent:?}"
        );
    }

    for bad in ["https://web.forge.test/", "web.forge.test"] {
        let b = guarded(json!({ "signInOrigin": bad }));
        let err = login_into(&b, &root.0.join("bad"), "dev", "member")
            .await
            .unwrap_err();
        assert!(
            err.contains("`signInOrigin` is the origin a browser signs in from"),
            "{bad}: {err}"
        );
    }
}
