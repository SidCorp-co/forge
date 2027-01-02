//! What a signed-in session hands back: the header lines `curl -H @<file>` sends and Playwright's `storageState`.

use std::io::Write;
use std::path::Path;

use serde_json::{json, Value};

use super::{Session, SessionFiles};

pub(crate) fn csrf_line(session: &Session) -> Option<String> {
    session.csrf.as_ref().map(|(h, v)| format!("{h}: {v}"))
}

pub(crate) fn header_file(session: &Session) -> String {
    let mut lines = header_line(session);
    if let Some((header, value)) = &session.csrf {
        if session.bearer.is_some() {
            let (_, cookie) = parts_of(session);
            lines.push_str(&format!("Cookie: {}\n", cookie.unwrap_or_default()));
        }
        lines.push_str(&format!("{header}: {value}\n"));
    }
    lines
}

pub(crate) fn header_line(session: &Session) -> String {
    match &session.bearer {
        Some(t) => format!("Authorization: Bearer {t}\n"),
        None => format!(
            "Cookie: {}\n",
            session
                .cookies
                .iter()
                .map(|c| format!("{}={}", c.name, c.value))
                .collect::<Vec<_>>()
                .join("; ")
        ),
    }
}

pub(crate) fn parts_of(session: &Session) -> (Option<String>, Option<String>) {
    let cookie = (!session.cookies.is_empty()).then(|| {
        session
            .cookies
            .iter()
            .map(|c| format!("{}={}", c.name, c.value))
            .collect::<Vec<_>>()
            .join("; ")
    });
    (session.bearer.clone(), cookie)
}

pub(crate) fn values_of(session: &Session) -> Vec<String> {
    let (token, cookie) = parts_of(session);
    token
        .into_iter()
        .chain(cookie)
        .chain(session.cookies.iter().map(|c| c.value.clone()))
        .chain(session.local_storage.iter().map(|(_, v)| v.clone()))
        .chain(session.csrf.iter().map(|(_, v)| v.clone()))
        .collect()
}

fn storage_state(session: &Session) -> Value {
    let cookies: Vec<Value> = session
        .cookies
        .iter()
        .map(|c| {
            json!({
                "name": c.name,
                "value": c.value,
                "domain": c.domain,
                "path": c.path,
                "expires": c.expires,
                "httpOnly": c.http_only,
                "secure": c.secure,
                "sameSite": c.same_site,
            })
        })
        .collect();
    let items: Vec<Value> = session
        .local_storage
        .iter()
        .map(|(name, value)| json!({ "name": name, "value": value }))
        .collect();
    let origins: Vec<Value> = if items.is_empty() {
        Vec::new()
    } else {
        vec![json!({ "origin": session.origin, "localStorage": items })]
    };
    json!({ "cookies": cookies, "origins": origins })
}

fn replace_owner_only(path: &Path, body: &[u8]) -> std::io::Result<()> {
    let _ = std::fs::remove_file(path);
    let mut open = std::fs::OpenOptions::new();
    open.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open.mode(0o600);
    }
    open.open(path)?.write_all(body)
}

pub(crate) fn write_session(
    dir: &Path,
    profile: &str,
    actor: &str,
    session: &Session,
) -> std::io::Result<SessionFiles> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    let stem = format!("{profile}-actor-{actor}");
    // the `<stem>.json` a judge-login from before ISS-959 left held the password
    let _ = std::fs::remove_file(dir.join(format!("{stem}.json")));
    let files = SessionFiles {
        header: dir.join(format!("{stem}.header")),
        state: dir.join(format!("{stem}.storage-state.json")),
    };
    replace_owner_only(&files.header, header_file(session).as_bytes())?;
    let state = serde_json::to_string_pretty(&storage_state(session))?;
    if let Err(e) = replace_owner_only(&files.state, format!("{state}\n").as_bytes()) {
        let _ = std::fs::remove_file(&files.header);
        return Err(e);
    }
    Ok(files)
}

pub(crate) fn client_headers(session: &Session, browser: bool) -> Option<Vec<(String, String)>> {
    if !browser {
        return Some(
            header_file(session)
                .lines()
                .filter_map(|l| l.split_once(": "))
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
        );
    }
    let (_, cookie) = parts_of(session);
    let mut headers = vec![
        ("Cookie".to_string(), cookie?),
        ("Origin".to_string(), session.origin.clone()),
    ];
    headers.extend(session.csrf.iter().map(|(h, v)| (h.clone(), v.clone())));
    Some(headers)
}
