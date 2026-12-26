//! The pictures a master's room post names from its checkout, read here and sent with the post
//! (ISS-1717 c23).
//!
//! Core runs elsewhere and never sees this box's files, so a master names a picture by its path
//! relative to the checkout, `attachments: [{ "target": "checkout", "path": "docs/shot.png" }]`, and
//! `forge-runner api` reads it into `contentBase64` before `POST projects/<id>/support/master-posts`
//! goes out. The path is resolved here, symlinks followed, and refused by name where it leaves the
//! checkout (absolute, `..`, or a symlink out), is no file, is no png, jpg, webp or gif by its own
//! bytes, or holds more than a room's picture does. A refused post goes out not at all. Core checks
//! the path, type and size again on the bytes it receives
//! (`packages/core/src/support/master-post-images.ts:checkCheckoutFile`).

use std::path::{Path, PathBuf};
use std::process::Command;

use base64::Engine as _;
use serde_json::Value;

/// The bytes a room's picture holds (`ROOM_IMAGE_CAPS.bytes` in `@forge/contracts/support`).
const PICTURE_BYTES_MAX: u64 = 4_000_000;

/// What a path must be, said on every refusal.
const VALID: &str = "a path relative to the project checkout, with no `..` segment and no symlink leading out of it, naming a png, jpg, webp or gif of at most 4000000 bytes";

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Attach {
    /// Not a master post, or one naming no checkout file: the body goes as written.
    Untouched,
    /// The body with each checkout file's bytes added.
    Sent(String),
    /// A checkout file that cannot go, as `CODE: why`; nothing is posted.
    Refused(String),
}

/// Whether `method path` is a master's room post: `POST projects/<id>/support/master-posts`.
fn is_master_post(method: &str, path: &str) -> bool {
    if !method.eq_ignore_ascii_case("POST") {
        return false;
    }
    let path = path.split(['?', '#']).next().unwrap_or("");
    let path = path.trim_start_matches('/');
    let path = path.strip_prefix("api/").unwrap_or(path);
    let segments: Vec<&str> = path.trim_end_matches('/').split('/').collect();
    matches!(segments.as_slice(), ["projects", id, "support", "master-posts"] if !id.is_empty())
}

/// The checkout `here` is in: the top of its git work tree.
fn checkout_root(here: &Path) -> Result<PathBuf, String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(here)
        .args(["rev-parse", "--show-toplevel"])
        .output()
        .map_err(|e| format!("git could not be run: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "{} is in no git checkout, so a checkout file has nothing to be read from; run this from the project checkout",
            here.display()
        ));
    }
    Ok(PathBuf::from(
        String::from_utf8_lossy(&out.stdout).trim().to_string(),
    ))
}

fn picture_kind(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("png");
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("jpg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("gif");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    None
}

fn kind_of_ext(path: &str) -> Option<&'static str> {
    match path.rsplit('.').next()?.to_ascii_lowercase().as_str() {
        "png" => Some("png"),
        "jpg" | "jpeg" => Some("jpg"),
        "gif" => Some("gif"),
        "webp" => Some("webp"),
        _ => None,
    }
}

fn refused(code: &str, named: &str, why: &str) -> String {
    format!("{code}: checkout file {named} {why}; name {VALID}. Nothing was posted.")
}

/// The bytes of the picture `rel` names inside `root`, or the refusal saying why it cannot go.
pub(crate) fn read_checkout_picture(root: &Path, rel: &str) -> Result<Vec<u8>, String> {
    const OUTSIDE: &str = "SUPPORT_POST_FILE_OUTSIDE_CHECKOUT";
    if rel.starts_with(['/', '\\', '~']) || rel.chars().nth(1) == Some(':') {
        return Err(refused(OUTSIDE, rel, "is absolute"));
    }
    if rel.chars().any(|c| c == '\\' || c.is_control()) {
        return Err(refused(
            OUTSIDE,
            rel,
            "holds a backslash or a control character",
        ));
    }
    if rel.split('/').any(|seg| seg == "..") {
        return Err(refused(OUTSIDE, rel, "climbs out through `..`"));
    }
    let root = root.canonicalize().map_err(|e| {
        refused(
            OUTSIDE,
            rel,
            &format!("has no checkout to resolve in ({e})"),
        )
    })?;
    let full = root.join(rel).canonicalize().map_err(|_| {
        refused(
            "SUPPORT_POST_FILE_MISSING",
            rel,
            "names nothing in the checkout",
        )
    })?;
    if !full.starts_with(&root) {
        return Err(refused(
            OUTSIDE,
            rel,
            &format!(
                "resolves through a symlink to {}, outside the checkout",
                full.display()
            ),
        ));
    }
    let meta = std::fs::metadata(&full).map_err(|e| {
        refused(
            "SUPPORT_POST_FILE_MISSING",
            rel,
            &format!("cannot be read ({e})"),
        )
    })?;
    if !meta.is_file() {
        return Err(refused("SUPPORT_POST_FILE_MISSING", rel, "is no file"));
    }
    if meta.len() > PICTURE_BYTES_MAX {
        return Err(refused(
            "SUPPORT_POST_IMAGE_TOO_LARGE",
            rel,
            &format!(
                "is {} bytes, over the {PICTURE_BYTES_MAX} a room's picture holds",
                meta.len()
            ),
        ));
    }
    let bytes = std::fs::read(&full).map_err(|e| {
        refused(
            "SUPPORT_POST_FILE_MISSING",
            rel,
            &format!("cannot be read ({e})"),
        )
    })?;
    let by_bytes = picture_kind(&bytes);
    if by_bytes.is_none() || by_bytes != kind_of_ext(rel) {
        let what = match by_bytes {
            Some(kind) => format!("a {kind} by its bytes under another name"),
            None => "no png, jpg, webp or gif by its own bytes".to_string(),
        };
        return Err(refused(
            "SUPPORT_POST_IMAGE_NOT_AN_IMAGE",
            rel,
            &format!("is {what}"),
        ));
    }
    Ok(bytes)
}

/// The master post with each checkout file's bytes read from the checkout `here` is in.
pub(crate) fn attach(method: &str, path: &str, body: &str, here: &Path) -> Attach {
    if !is_master_post(method, path) {
        return Attach::Untouched;
    }
    let Ok(Value::Object(mut object)) = serde_json::from_str::<Value>(body) else {
        return Attach::Untouched;
    };
    let Some(Value::Array(items)) = object.get_mut("attachments") else {
        return Attach::Untouched;
    };
    let mut root: Option<PathBuf> = None;
    let mut read_any = false;
    for item in items.iter_mut() {
        let Value::Object(item) = item else { continue };
        if item.get("target").and_then(Value::as_str) != Some("checkout") {
            continue;
        }
        let Some(rel) = item.get("path").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        if item.contains_key("contentBase64") {
            return Attach::Refused(format!(
                "SUPPORT_POST_FILE_BYTES_GIVEN: checkout file {rel} carries its own contentBase64; name the file by `path` alone and this command reads it from the checkout, refusing a path that leaves it. Nothing was posted."
            ));
        }
        let root = match &root {
            Some(r) => r.clone(),
            None => match checkout_root(here) {
                Ok(r) => root.insert(r).clone(),
                Err(why) => {
                    return Attach::Refused(format!("SUPPORT_POST_FILE_OUTSIDE_CHECKOUT: {why}"))
                }
            },
        };
        match read_checkout_picture(&root, rel.trim()) {
            Ok(bytes) => {
                item.insert(
                    "contentBase64".to_string(),
                    Value::String(base64::engine::general_purpose::STANDARD.encode(bytes)),
                );
                read_any = true;
            }
            Err(why) => return Attach::Refused(why),
        }
    }
    if !read_any {
        return Attach::Untouched;
    }
    Attach::Sent(Value::Object(object).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";

    /// A checkout holding a picture, a text file named as a picture, an oversize picture, a symlink
    /// to a picture outside it and one to a picture inside it; and the outside picture.
    fn scratch() -> (PathBuf, PathBuf) {
        let id = uuid::Uuid::new_v4();
        let base = std::env::temp_dir().join(format!("forge-checkout-files-{id}"));
        let repo = base.join("repo");
        let outside = base.join("outside");
        std::fs::create_dir_all(repo.join("docs")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let git = Command::new("git")
            .arg("-C")
            .arg(&repo)
            .args(["init", "-q"])
            .output()
            .unwrap();
        assert!(git.status.success());
        std::fs::write(repo.join("docs/shot.png"), PNG).unwrap();
        std::fs::write(repo.join("docs/notes.png"), b"just text").unwrap();
        let mut big = PNG.to_vec();
        big.resize(PICTURE_BYTES_MAX as usize + 1, 0);
        std::fs::write(repo.join("docs/big.png"), big).unwrap();
        std::fs::write(outside.join("secret.png"), PNG).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.join("secret.png"), repo.join("docs/out.png"))
                .unwrap();
            std::os::unix::fs::symlink(repo.join("docs/shot.png"), repo.join("docs/in.png"))
                .unwrap();
        }
        (repo, outside)
    }

    fn post(path: &str) -> String {
        json!({
            "rid": "r1",
            "text": "Here is the screen.",
            "attachments": [{ "target": "checkout", "path": path }],
        })
        .to_string()
    }

    const ROUTE: &str = "projects/p1/support/master-posts";

    #[test]
    fn a_checkout_picture_goes_with_its_bytes_read_here() {
        let (repo, _) = scratch();
        let Attach::Sent(sent) = attach("POST", ROUTE, &post("docs/shot.png"), &repo.join("docs"))
        else {
            panic!("the picture was not read");
        };
        let sent: Value = serde_json::from_str(&sent).unwrap();
        let b64 = sent["attachments"][0]["contentBase64"].as_str().unwrap();
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(b64)
                .unwrap(),
            PNG
        );
        assert_eq!(sent["attachments"][0]["path"], "docs/shot.png");
        assert_eq!(sent["text"], "Here is the screen.");
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_staying_inside_the_checkout_is_read() {
        let (repo, _) = scratch();
        assert!(matches!(
            attach("POST", ROUTE, &post("docs/in.png"), &repo),
            Attach::Sent(_)
        ));
    }

    fn refusal(repo: &Path, path: &str) -> String {
        match attach("POST", &format!("/api/{ROUTE}"), &post(path), repo) {
            Attach::Refused(why) => why,
            other => panic!("{path} was not refused: {other:?}"),
        }
    }

    #[test]
    fn a_path_leaving_the_checkout_is_refused_by_name() {
        let (repo, outside) = scratch();
        let abs = outside.join("secret.png").display().to_string();
        for path in [
            abs.as_str(),
            "../outside/secret.png",
            "docs/../../outside/secret.png",
        ] {
            let why = refusal(&repo, path);
            assert!(
                why.starts_with("SUPPORT_POST_FILE_OUTSIDE_CHECKOUT: "),
                "{path}: {why}"
            );
            assert!(why.contains("Nothing was posted"), "{why}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_out_of_the_checkout_is_refused_by_name() {
        let (repo, _) = scratch();
        let why = refusal(&repo, "docs/out.png");
        assert!(
            why.starts_with("SUPPORT_POST_FILE_OUTSIDE_CHECKOUT: "),
            "{why}"
        );
        assert!(why.contains("through a symlink"), "{why}");
    }

    #[test]
    fn a_file_that_is_no_picture_or_too_large_or_missing_is_refused_by_name() {
        let (repo, _) = scratch();
        assert!(refusal(&repo, "docs/notes.png").starts_with("SUPPORT_POST_IMAGE_NOT_AN_IMAGE: "));
        assert!(refusal(&repo, "docs/big.png").starts_with("SUPPORT_POST_IMAGE_TOO_LARGE: "));
        assert!(refusal(&repo, "docs/none.png").starts_with("SUPPORT_POST_FILE_MISSING: "));
        std::fs::copy(repo.join("docs/shot.png"), repo.join("docs/shot.txt")).unwrap();
        assert!(refusal(&repo, "docs/shot.txt").starts_with("SUPPORT_POST_IMAGE_NOT_AN_IMAGE: "));
    }

    #[test]
    fn a_checkout_file_carrying_its_own_bytes_is_refused_by_name() {
        let (repo, _) = scratch();
        let given = json!({ "text": "x", "attachments": [
            { "target": "checkout", "path": "docs/out.png", "contentBase64": "AAAA" },
        ] })
        .to_string();
        let Attach::Refused(why) = attach("POST", ROUTE, &given, &repo) else {
            panic!("bytes the caller read went out unchecked");
        };
        assert!(why.starts_with("SUPPORT_POST_FILE_BYTES_GIVEN: "), "{why}");
    }

    #[test]
    fn another_route_or_no_checkout_file_goes_as_written() {
        let (repo, _) = scratch();
        assert_eq!(
            attach(
                "POST",
                "projects/p1/support/master-tells",
                &post("docs/shot.png"),
                &repo
            ),
            Attach::Untouched
        );
        assert_eq!(
            attach("GET", ROUTE, &post("docs/shot.png"), &repo),
            Attach::Untouched
        );
        let uploads = json!({ "text": "x", "attachments": [
            { "target": "issue", "attachmentId": "a1" },
        ] })
        .to_string();
        assert_eq!(attach("POST", ROUTE, &uploads, &repo), Attach::Untouched);
    }
}
