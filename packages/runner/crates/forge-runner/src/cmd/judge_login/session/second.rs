//! The one-time code and CSRF parts of a sign-in; core reads the same keys (ISS-2402 c14).

use reqwest::Url;
use runner_transport::rollover::{self, ROLLOVER};
use serde_json::{Map, Value};
use sha1::{Digest, Sha1};

use super::{cookies_of, Cookie};

const STEP_SECONDS: u64 = 30;
const SEED_MIN_BYTES: usize = 10;

pub(crate) struct Totp {
    seed: Vec<u8>,
    pub(super) field: Option<String>,
}

pub(crate) struct Csrf {
    pub(super) route: String,
    pub(super) cookie: String,
    pub(super) header: String,
}

/// A CSRF token the sign-in's own answer carries (ISS-2402 c17): the header that sends it back.
pub(crate) struct Answered {
    pub(super) header: String,
    pub(super) token_path: String,
}

#[derive(Default)]
pub(crate) struct Second {
    pub(super) totp: Option<Totp>,
    pub(super) csrf: Option<Csrf>,
    pub(super) answered: Option<Answered>,
}

fn base32(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let (mut bits, mut held) = (0u32, 0u32);
    for c in text.chars().filter(|c| !matches!(c, ' ' | '=')) {
        let v = match c.to_ascii_uppercase() {
            c @ 'A'..='Z' => c as u32 - 'A' as u32,
            c @ '2'..='7' => c as u32 - '2' as u32 + 26,
            _ => return None,
        };
        held = (held << 5 | v) & 0xfff;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((held >> bits) as u8);
        }
    }
    (out.len() >= SEED_MIN_BYTES).then_some(out)
}

fn hmac_sha1(key: &[u8], message: &[u8]) -> Vec<u8> {
    let mut block = [0u8; 64];
    if key.len() > block.len() {
        block[..20].copy_from_slice(&Sha1::digest(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let inner = Sha1::new()
        .chain_update(block.map(|b| b ^ 0x36))
        .chain_update(message)
        .finalize();
    Sha1::new()
        .chain_update(block.map(|b| b ^ 0x5c))
        .chain_update(inner)
        .finalize()
        .to_vec()
}

impl Totp {
    pub(super) fn at(&self, unix: u64) -> String {
        let mac = hmac_sha1(&self.seed, &(unix / STEP_SECONDS).to_be_bytes());
        let off = usize::from(mac[19] & 0x0f);
        let word = u32::from_be_bytes([mac[off], mac[off + 1], mac[off + 2], mac[off + 3]]);
        format!("{:06}", (word & 0x7fff_ffff) % 1_000_000)
    }
}

fn name_of(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str).filter(|s| {
        !s.is_empty()
            && s.len() <= 64
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    })
}

fn csrf_of(v: &Value) -> Option<Csrf> {
    let o = v.as_object()?;
    if o.keys()
        .any(|k| !matches!(k.as_str(), "route" | "cookie" | "header"))
    {
        return None;
    }
    let route = o.get("route")?.as_str()?;
    (route.starts_with('/') && !route.starts_with("//")).then_some(())?;
    Some(Csrf {
        route: route.to_string(),
        cookie: name_of(o.get("cookie"))?.to_string(),
        header: name_of(o.get("header"))?.to_string(),
    })
}

fn answered_of(v: &Value) -> Option<Answered> {
    let o = v.as_object()?;
    if o.len() != 2 {
        return None;
    }
    let path = o.get("tokenPath")?;
    super::token_path_refusal(path).is_none().then_some(())?;
    Some(Answered {
        header: name_of(o.get("header"))?.to_string(),
        token_path: path.as_str()?.to_string(),
    })
}

/// The CSRF pair a session writes: the declared header with the answer's token, else `held`; none
/// where the answer carries nothing at the declared pointer.
pub(super) fn answered(
    declared: Option<&Answered>,
    answer: &Value,
    held: Option<(String, String)>,
) -> Option<Option<(String, String)>> {
    let Some(declared) = declared else {
        return Some(held);
    };
    let token = answer
        .pointer(&declared.token_path)
        .and_then(Value::as_str)
        .filter(|t| !t.is_empty())?;
    Some(Some((declared.header.clone(), token.to_string())))
}

/// The pointer in a sign-in's answer whose key reads as a CSRF token, for the line naming what to
/// declare; a key only, never its value.
pub(super) fn token_seen(answer: &Value) -> Option<String> {
    ["", "/data"].iter().find_map(|at| {
        let held = answer.pointer(at)?.as_object()?;
        held.iter()
            .filter(|(_, v)| v.is_string())
            .map(|(k, _)| k)
            .find(|k| {
                let lower = k.to_ascii_lowercase();
                (lower.contains("csrf") || lower.contains("xsrf")) && super::shown(k).is_some()
            })
            .map(|k| format!("{at}/{k}"))
    })
}

pub(crate) fn parse(o: &Map<String, Value>, body: Option<&Value>) -> Result<Second, String> {
    let in_body = body.is_some_and(holds_totp);
    let totp = match o.get("totpSeed") {
        None if o.contains_key("totpField") || in_body => {
            return Err(
                "`totpField` or a `$totp` leaf names a one-time code, and the secret holds \
                 no `totpSeed` to make it from"
                    .to_string(),
            )
        }
        None => None,
        Some(seed) => {
            let seed = seed.as_str().and_then(base32).ok_or(
                "`totpSeed` is the authenticator's base32 seed, 16 characters or more".to_string(),
            )?;
            let field = name_of(o.get("totpField")).map(str::to_string);
            if o.contains_key("totpField") && field.is_none() {
                return Err(
                    "`totpField` is the body field the one-time code is sent in".to_string()
                );
            }
            if body.is_some() && (field.is_some() || !in_body) {
                return Err(
                    "with a `loginBody`, the one-time code goes where a leaf is exactly \
                     `$totp`, and no `totpField` is named"
                        .to_string(),
                );
            }
            if body.is_none() && field.is_none() {
                return Err(
                    "the secret names a `totpSeed` and no `totpField`, the body field the \
                     sign-in route reads the code in"
                        .to_string(),
                );
            }
            Some(Totp { seed, field })
        }
    };
    let declared = o.get("csrf");
    let answered = declared.and_then(answered_of);
    let csrf = match declared.filter(|_| answered.is_none()) {
        None => None,
        Some(v) => Some(csrf_of(v).ok_or(
            "`csrf` is {\"route\": \"/path\", \"cookie\": \"<name>\", \"header\": \"<name>\"}: the \
             path that sets the CSRF cookie, the cookie, and the header that echoes it; or \
             {\"header\": \"<name>\", \"tokenPath\": \"/pointer\"}: the header that sends the token the \
             sign-in's answer carries at that pointer"
                .to_string(),
        )?),
    };
    Ok(Second {
        totp,
        csrf,
        answered,
    })
}

fn holds_totp(v: &Value) -> bool {
    match v {
        Value::String(s) => s == "$totp",
        Value::Array(a) => a.iter().any(holds_totp),
        Value::Object(o) => o.values().any(holds_totp),
        _ => false,
    }
}

#[derive(Default)]
pub(super) struct Preflight {
    jar: Vec<Cookie>,
    echo: Option<(String, String)>,
}

pub(super) async fn preflight(
    declared: Option<&Csrf>,
    http: &reqwest::Client,
    url: &Url,
    host: &str,
    now: i64,
) -> Result<Preflight, String> {
    let Some(declared) = declared else {
        return Ok(Preflight::default());
    };
    let at = url
        .join(&declared.route)
        .map_err(|_| "`csrf.route` joins no URL".to_string())?;
    let resp = rollover::send_builder(http.get(at), ROLLOVER)
        .await
        .map_err(|e| format!("its CSRF route could not be reached ({})", e.without_url()))?;
    let jar = cookies_of(resp.headers(), host, now);
    let Some(set) = jar.iter().find(|c| c.name == declared.cookie) else {
        return Err(format!(
            "its CSRF route answered {} and set no cookie `{}`",
            resp.status(),
            declared.cookie
        ));
    };
    let echo = Some((declared.header.clone(), decoded(&set.value)));
    Ok(Preflight { jar, echo })
}

impl Preflight {
    pub(super) fn apply(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        let Some((header, value)) = &self.echo else {
            return request;
        };
        let held: Vec<String> = self
            .jar
            .iter()
            .map(|c| format!("{}={}", c.name, c.value))
            .collect();
        request
            .header(header.as_str(), value)
            .header("cookie", held.join("; "))
    }

    pub(super) fn settle(
        self,
        declared: Option<&Csrf>,
        signed: Vec<Cookie>,
    ) -> (Vec<Cookie>, Option<(String, String)>) {
        let mut jar = self.jar;
        for set in signed {
            jar.retain(|c| (&c.name, &c.domain, &c.path) != (&set.name, &set.domain, &set.path));
            jar.push(set);
        }
        let csrf = self.echo.map(|(header, before)| {
            let now = declared.and_then(|d| jar.iter().find(|c| c.name == d.cookie));
            (header, now.map_or(before, |c| decoded(&c.value)))
        });
        (jar, csrf)
    }
}

pub(super) fn decoded(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let hex = (bytes[at] == b'%')
            .then(|| value.get(at + 1..at + 3))
            .flatten()
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        match hex {
            Some(b) => {
                out.push(b);
                at += 3;
            }
            None => {
                out.push(bytes[at]);
                at += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
pub(crate) fn code_for(seed: &str, unix: u64) -> String {
    let seed = base32(seed).unwrap_or_default();
    Totp { seed, field: None }.at(unix)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_code_is_rfc_6238s() {
        let totp = Totp {
            seed: base32("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ").unwrap(),
            field: None,
        };
        assert_eq!(totp.at(59), "287082");
        assert_eq!(totp.at(1_111_111_109), "081804");
        assert_eq!(totp.at(2_000_000_000), "279037");
    }

    #[test]
    fn a_half_declared_second_factor_is_refused_without_its_value() {
        let why = |v: Value, body: Option<Value>| {
            parse(v.as_object().unwrap(), body.as_ref())
                .err()
                .unwrap_or_default()
        };
        let seed = "GEZDGNBVGY3TQOJQ";
        assert!(why(json!({ "totpSeed": seed }), None).contains("no `totpField`"));
        assert!(why(json!({ "totpField": "code" }), None).contains("no `totpSeed`"));
        let bad = why(
            json!({ "totpSeed": "not base32!", "totpField": "code" }),
            None,
        );
        assert!(
            bad.contains("base32") && !bad.contains("not base32!"),
            "{bad}"
        );
        assert!(why(json!({ "totpSeed": seed }), Some(json!({ "p": "x" }))).contains("`$totp`"));
        assert!(why(json!({ "csrf": { "route": "//x" } }), None).contains("`csrf` is"));
        assert_eq!(decoded("a%3Db%7C"), "a=b|");
    }
}
