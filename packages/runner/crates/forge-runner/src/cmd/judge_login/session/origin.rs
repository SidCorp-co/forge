//! The Origin a sign-in is sent with, and what a refusal of it says (ISS-1967, ISS-2221).

use reqwest::Url;

use super::{Deployment, Secret};

/// The Origin a sign-in is sent with: the secret's `signInOrigin`, else the judged environment's own
/// web origin, as a room look's sign-in sends it (ISS-1849, ISS-1967).
pub(super) enum SentOrigin {
    Secret(String),
    Environment(String),
    None,
}

pub(super) fn sent_origin(secret: &Secret, deployment: Option<&Deployment>) -> SentOrigin {
    if let Some(o) = &secret.sign_in_origin {
        return SentOrigin::Secret(o.clone());
    }
    deployment
        .and_then(|d| d.url.as_deref())
        .and_then(|u| Url::parse(u).ok())
        .filter(|u| matches!(u.scheme(), "http" | "https"))
        .map_or(SentOrigin::None, |u| {
            SentOrigin::Environment(u.origin().ascii_serialization())
        })
}

/// What a 403 that reads as an origin refusal (its code names an origin, or the secret names no
/// `signInOrigin`) adds to the refusal: the Origin sent and where it came from, and where
/// `signInOrigin` is set, by whom, and its shape (ISS-1824, ISS-1967, ISS-2221).
pub(super) fn origin_hint(status: reqwest::StatusCode, code: &str, sent: &SentOrigin) -> String {
    let named = code.to_ascii_lowercase().contains("origin");
    if status != reqwest::StatusCode::FORBIDDEN
        || !(named || !matches!(sent, SentOrigin::Secret(_)))
    {
        return String::new();
    }
    let sent_line = match sent {
        SentOrigin::Secret(o) => format!("the secret's `signInOrigin` {o} was sent as its Origin and refused; name the origin the app admits"),
        SentOrigin::Environment(o) => format!("the secret names no `signInOrigin`, so the environment's origin {o} was sent as its Origin and refused"),
        SentOrigin::None => "this request carried no Origin".to_string(),
    };
    format!(
        ". judge-login can send an Origin: {sent_line}. `signInOrigin` is a key of the actor's \
         sign-in secret, set by a person holding `env.manage`: the origin a browser signs in from, \
         `https://<host>[:<port>]`, or `http://` to this machine alone, with no path, user part, \
         query or fragment, such as `https://admin.example.com`"
    )
}
