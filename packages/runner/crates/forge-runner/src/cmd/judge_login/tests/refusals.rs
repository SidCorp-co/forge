use super::*;

/// Each answer `judge-login` cannot sign in with, and what its refusal says: `api` signs the
/// right password in, `redirecting` answers it with a redirect.
pub(super) fn refusals(api: &str, redirecting: &str) -> Vec<(&'static str, Value, &'static str)> {
    let with = forge_secret_with;
    let unrouted = {
        let mut a = answer(api, &forge_secret());
        a["deployment"]["routes"] = Value::Null;
        a
    };
    let undeployed = {
        let mut a = answer(api, &forge_secret());
        a.as_object_mut().unwrap().remove("deployment");
        a
    };
    vec![
        (
            "a plain account:password value",
            answer(api, &format!("{EMAIL}:{PASSWORD}")),
            "is not the self-describing form",
        ),
        (
            "a key with no password",
            answer(api, &secret(json!({ "kind": "api-key", "key": PASSWORD }))),
            "(kind `api-key`) names no `password`",
        ),
        (
            "an account under no field a route reads",
            answer(api, &with(json!({ "email": null, "account": EMAIL }))),
            "names its account as `account`",
        ),
        (
            "two accounts",
            answer(api, &with(json!({ "login": EMAIL }))),
            "names `email` and `login` at once, and nothing says which the sign-in sends. Settle it without reading or retyping the value: PATCH /api/projects/7c1e0f2a-2095-4c60-9d11-5a1d6e0b2c60/variables/<the id of secret://dev/qa> {\"set\":{\"accountField\":\"<the field the sign-in route reads>\"}}. Who makes it: a project admin (project.admin) alone",
        ),
        (
            "an accountField naming a field the secret does not carry",
            answer(api, &with(json!({ "login": EMAIL, "accountField": "username" }))),
            "`accountField` is `username`, and the secret names no account under it",
        ),
        (
            "no sign-in route",
            answer(api, &with(json!({ "loginRoute": null }))),
            "add `loginRoute` without retyping the value: PATCH /api/projects/7c1e0f2a-2095-4c60-9d11-5a1d6e0b2c60/variables/<the id of secret://dev/qa> {\"set\":{\"loginRoute\":\"<https URL or /path>\"}}",
        ),
        (
            "a route under a key no real secret uses",
            answer(
                api,
                &with(json!({ "loginRoute": null, "signIn": "POST /api/auth/local" })),
            ),
            "names no sign-in route (it holds keys email, password, signIn)",
        ),
        (
            "a GET route",
            answer(api, &with(json!({ "loginRoute": "GET /api/auth/local" }))),
            "is a `GET`",
        ),
        (
            "a plain-http route off this machine",
            answer(
                api,
                &with(json!({ "loginRoute": "http://forge.test/api/auth/local" })),
            ),
            "over https only",
        ),
        (
            "a route with a user part",
            answer(
                api,
                &with(json!({ "loginRoute": "https://u:p@forge.test/api/auth/local" })),
            ),
            "carries a user part",
        ),
        (
            "a wrong password",
            answer(api, &with(json!({ "password": "not-the-password" }))),
            "was refused: 401 Unauthorized INVALID_CREDENTIALS; nothing was written",
        ),
        (
            "a redirect",
            answer(redirecting, &forge_secret()),
            "a redirect, and judge-login sends a password to no second origin",
        ),
        (
            "services and no routes",
            unrouted,
            "declares services and no `routes`",
        ),
        (
            "no deployment from core",
            undeployed,
            "core answered no deployment",
        ),
    ]
}

fn forge_secret_with(extra: Value) -> String {
    let mut o = json!({ "loginRoute": "/api/auth/local", "email": EMAIL, "password": PASSWORD });
    for (k, v) in extra.as_object().unwrap() {
        if v.is_null() {
            o.as_object_mut().unwrap().remove(k);
        } else {
            o[k] = v.clone();
        }
    }
    o.to_string()
}
