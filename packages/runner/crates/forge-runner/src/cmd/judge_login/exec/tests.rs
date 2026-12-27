//! `judge-exec` with planted values: what a command receives, and that neither what it prints nor
//! any file holds them (ISS-2322). No assertion prints what it searched.

use super::*;
use serde_json::json;

const PASSWORD: &str = "M4ilbox-Plant-2322-zz";
const OTHER: &str = "0ther-Service-Plant-9911";

fn mailbox() -> String {
    json!({ "username": "support@example.test", "password": PASSWORD, "host": "mail.example.test" })
        .to_string()
}

fn answer(value: &str) -> Value {
    json!({ "secrets": [{ "ref": "secret://stg/mail-support", "value": value }] })
}

fn leaked(bytes: &[u8]) -> bool {
    let basic = base64::engine::general_purpose::STANDARD
        .encode(format!("support@example.test:{PASSWORD}"));
    [PASSWORD, basic.as_str()]
        .iter()
        .any(|n| bytes.windows(n.len()).any(|w| w == n.as_bytes()))
}

async fn ran(script: &str, wanted: &[&str], stdin: bool) -> (i32, Vec<u8>, Vec<u8>) {
    let wanted: Vec<String> = wanted.iter().map(|s| s.to_string()).collect();
    let handoff = handoff_of(
        &answer(&mailbox()),
        &Choice::Service("mail-support".into()),
        &as_vars(&wanted).unwrap(),
        stdin,
        super::super::session::PUBLIC_ONLY,
    )
    .await
    .unwrap();
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let command = ["sh", "-c", script].map(str::to_string);
    let code = spawn(&command, handoff, &mut out, &mut err).await.unwrap();
    (code, out, err)
}

#[tokio::test]
async fn a_planted_value_is_in_neither_stream_whether_the_command_succeeds_or_fails() {
    let script = r#"
        test "$FORGE_SECRET_PASSWORD" = "$MAIL_PASS" || exit 9
        printf 'login ok for %s\n' "$FORGE_SECRET_USERNAME"
        echo "$FORGE_SECRET"
        printf '%s' "$FORGE_SECRET_PASSWORD" >&2
        printf '%s:%s' "$FORGE_SECRET_USERNAME" "$FORGE_SECRET_PASSWORD" | base64 -w0
        env
        env >&2
        exit "${CODE:-0}""#;
    for (prefix, expected) in [("", 0), ("CODE=7\n", 7)] {
        let (code, out, err) =
            ran(&format!("{prefix}{script}"), &["MAIL_PASS=password"], false).await;
        assert_eq!(code, expected);
        assert!(!leaked(&out), "the value reached stdout");
        assert!(!leaked(&err), "the value reached stderr");
        let out = String::from_utf8_lossy(&out).into_owned();
        assert!(out.contains("login ok for support@example.test") || out.contains("login ok for"));
        assert!(out.contains(REDACTED));
    }
}

#[tokio::test]
async fn a_value_split_across_writes_is_replaced_and_the_rest_passes_unchanged() {
    let needles = needles_of([PASSWORD.to_string()]);
    let text = format!(
        "before {PASSWORD} between {PASSWORD}{} after",
        &PASSWORD[..5]
    );
    for size in 1..PASSWORD.len() + 2 {
        let (mut held, mut out) = (Vec::new(), Vec::new());
        for chunk in text.as_bytes().chunks(size) {
            held.extend_from_slice(chunk);
            out.extend(redact(&mut held, &needles, false));
        }
        out.extend(redact(&mut held, &needles, true));
        assert!(!leaked(&out), "leaked at chunk size {size}");
        assert_eq!(
            String::from_utf8(out).unwrap(),
            format!(
                "before {REDACTED} between {REDACTED}{} after",
                &PASSWORD[..5]
            )
        );
    }
}

#[tokio::test]
async fn stdin_carries_the_value_so_it_is_no_argument() {
    let (code, out, err) = ran(
        r#"IFS= read -r line; test "$line" = "$FORGE_SECRET" && cat /proc/$$/cmdline && echo "$line""#,
        &[],
        true,
    )
    .await;
    assert_eq!(code, 0);
    assert!(!leaked(&out) && !leaked(&err), "the value was printed");
}

#[tokio::test]
async fn no_file_holds_the_value_after_success_failure_or_interrupt() {
    let dir = std::env::temp_dir().join(format!("forge-judge-exec-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let at = dir.display();
    for (end, expected) in [("exit 0", 0), ("exit 3", 3), ("kill -INT $$", 130)] {
        let (code, _, _) = ran(&format!("cd {at}; export TMPDIR={at}; {end}"), &[], true).await;
        assert_eq!(code, expected);
    }
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[tokio::test]
async fn only_the_named_secret_reaches_the_command() {
    std::env::set_var("FORGE_SECRET_OUTER", OTHER);
    let (_, out, _) = ran(
        "env | grep -c -e 0ther-Service -e FORGE_SECRET_OUTER",
        &[],
        false,
    )
    .await;
    std::env::remove_var("FORGE_SECRET_OUTER");
    assert_eq!(out, b"0\n");
}

#[test]
fn a_name_or_key_it_cannot_honour_is_refused_before_anything_runs() {
    assert!(as_vars(&["1BAD".to_string()]).is_err());
    let refused = service_handoff(&mailbox(), &[("T".into(), Some("nope".into()))], false)
        .err()
        .unwrap();
    assert!(refused.contains("nope") && !refused.contains(PASSWORD));
    assert_eq!(
        super::super::secret_path(
            "stg",
            "self",
            &Choice::Service("mail-customer".into()),
            None
        ),
        "/api/jobs/self/testing-profiles/stg/secrets?service=mail-customer"
    );
}
