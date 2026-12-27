use super::super::session::{Reach, PUBLIC_ONLY};
use super::*;

/// Every stub listens on this box, which only a test's reach admits.
pub(super) async fn login_into(
    answer: &Value,
    dir: &Path,
    profile: &str,
    actor: &str,
) -> Result<(SessionFiles, Session), String> {
    super::super::login_into(answer, dir, profile, actor, Reach { loopback: true }).await
}

/// ISS-2292: a project's route is dialled only over public addresses, by number or by name.
#[tokio::test]
async fn a_sign_in_reaches_no_address_inside_and_sends_it_nothing() {
    let (api, seen) = stub(Answers::TokenAndCookies).await;
    let port = api.rsplit(':').next().unwrap();
    let root = Scratch::new("inside");
    for (i, origin) in [
        api.clone(),
        format!("http://localhost:{port}"),
        "https://10.0.0.7".to_string(),
        "https://[fd00::1]".to_string(),
        "https://[::ffff:192.168.1.1]".to_string(),
        "https://169.254.169.254".to_string(),
    ]
    .into_iter()
    .enumerate()
    {
        let value = secret(json!({
            "loginRoute": format!("{origin}/api/auth/local"),
            "email": EMAIL,
            "password": PASSWORD,
        }));
        let dir = root.0.join(format!("inside-{i}"));
        let Err(why) =
            super::super::login_into(&answer(&api, &value), &dir, "dev", "member", PUBLIC_ONLY)
                .await
        else {
            panic!("{origin} was signed in at");
        };
        assert!(why.contains("not a public address"), "{origin}: {why}");
        assert!(!why.contains(PASSWORD), "{why}");
        assert!(!dir.exists(), "{origin} left files");
    }
    let sent = seen.lock().unwrap();
    assert!(sent.is_empty(), "{sent:?}");
}
