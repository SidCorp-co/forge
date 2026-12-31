//! `forge-runner sheet <link>` — read a Google Sheet a person linked, through the project's Google
//! binding, without a raw REST call (ISS-1589). It is `forge-runner api` on
//! `projects/<id>/integrations/google/sheet-reads` with the body built here, so the credential,
//! the project fence and every refusal are that command's: core resolves the binding and reads.

use clap::Args as ClapArgs;
use serde_json::{json, Map, Value};

use super::Ctx;

#[derive(ClapArgs)]
pub struct Args {
    /// The sheet's address as it was posted; with a `#gid` it names the tab too.
    pub link: Option<String>,
    /// The spreadsheet's id (between `/d/` and `/edit`), in place of the link.
    #[arg(long = "spreadsheet-id", conflicts_with = "link")]
    pub spreadsheet_id: Option<String>,
    /// The tab to read; the link's tab, else the first, when left out.
    #[arg(long)]
    pub tab: Option<String>,
    /// An A1 range, `Sheet1!A1:D50`.
    #[arg(long)]
    pub range: Option<String>,
    /// At most this many rows (core reads 100 by default, 500 at most).
    #[arg(long)]
    pub rows: Option<u32>,
    /// The project's id; `$FORGE_PROJECT_ID` (set in every pane a box starts) when left out.
    #[arg(long = "project-id")]
    pub project_id: Option<String>,
    /// Project slug for the call's fence, as `forge-runner api --project`.
    #[arg(long)]
    pub project: Option<String>,
}

/// The request body, holding only what was given: core reads the rest from the link or the binding.
pub fn body(a: &Args) -> Value {
    let mut out = Map::new();
    for (k, v) in [
        ("link", &a.link),
        ("spreadsheetId", &a.spreadsheet_id),
        ("tab", &a.tab),
        ("range", &a.range),
    ] {
        if let Some(v) = v {
            out.insert(k.into(), json!(v));
        }
    }
    if let Some(rows) = a.rows {
        out.insert("rows".into(), json!(rows));
    }
    Value::Object(out)
}

pub async fn run(ctx: Ctx, a: Args) -> anyhow::Result<()> {
    let Some(project_id) = a
        .project_id
        .clone()
        .or_else(|| std::env::var("FORGE_PROJECT_ID").ok().filter(|v| !v.is_empty()))
    else {
        anyhow::bail!(
            "no project to read the sheet through: pass --project-id <id> (in a pane a box started, $FORGE_PROJECT_ID holds it)"
        );
    };
    let call = super::api::Args {
        path: format!("projects/{project_id}/integrations/google/sheet-reads"),
        method: Some("POST".into()),
        data: Some(body(&a).to_string()),
        fields: Vec::new(),
        form: Vec::new(),
        project: a.project,
        headers: Vec::new(),
        include: false,
    };
    super::api::run(ctx, call).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(link: Option<&str>) -> Args {
        Args {
            link: link.map(str::to_string),
            spreadsheet_id: None,
            tab: None,
            range: None,
            rows: None,
            project_id: None,
            project: None,
        }
    }

    #[test]
    fn the_body_holds_only_what_was_given_under_the_route_s_own_names() {
        let mut a = args(Some("https://docs.google.com/spreadsheets/d/abc/edit#gid=7"));
        a.range = Some("Sheet1!A1:D50".into());
        a.rows = Some(20);
        assert_eq!(
            body(&a),
            json!({ "link": "https://docs.google.com/spreadsheets/d/abc/edit#gid=7", "range": "Sheet1!A1:D50", "rows": 20 })
        );
        let mut b = args(None);
        b.spreadsheet_id = Some("abc".into());
        b.tab = Some("Leads".into());
        assert_eq!(body(&b), json!({ "spreadsheetId": "abc", "tab": "Leads" }));
        assert_eq!(body(&args(None)), json!({}));
    }
}
