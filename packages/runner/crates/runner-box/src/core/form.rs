use runner_transport::api::{encode_form, FormPart};
use runner_transport::CoreClient;

pub(super) fn part(name: &str, file: &str, mime: &str, bytes: Vec<u8>) -> FormPart {
    FormPart {
        name: name.into(),
        filename: Some(file.into()),
        mime: Some(mime.into()),
        bytes,
    }
}

pub(super) async fn send_form(
    core: &CoreClient,
    path: &str,
    parts: &[FormPart],
    what: &str,
) -> Result<(), String> {
    let (content_type, body) = encode_form(parts);
    let r = core
        .post(path)
        .header("content-type", content_type)
        .body(body)
        .send()
        .await
        .map_err(|e| format!("the {what} did not reach core: {e}"))?;
    if r.status().is_success() {
        Ok(())
    } else {
        let status = r.status();
        Err(format!(
            "core refused the {what} {status}: {}",
            r.text().await.unwrap_or_default()
        ))
    }
}
