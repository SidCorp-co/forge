//! What a Claude Code screen shows it has stopped on (ISS-2408).

use runner_transport::adopted::Stop;
use runner_workspace::composer::{self, Standing};

const TEXT_CHARS: usize = 400;
const OPTION_CHARS: usize = 200;
const OPTIONS_MAX: usize = 8;
const BANNER_LINES: usize = 6;

const GLYPHS: [char; 8] = [
    '\u{23bf}', '\u{25cf}', '\u{26a0}', '\u{273b}', '\u{00b7}', '>', '|', '!',
];

pub fn stalls(kind: &str) -> bool {
    matches!(
        kind,
        "account_switch" | "login_required" | "auto_continue_stopped" | "usage_limit"
    )
}

pub fn on_screen(screen: &str) -> Option<Stop> {
    let standing = composer::standing(screen);
    if standing == Standing::Nothing {
        return banner(screen);
    }
    let text = dialog_of(screen);
    let kind = match standing {
        Standing::UsageLimit { .. } => "usage_limit",
        _ if crate::prompt_watch::account_dialog(&text) => "account_switch",
        _ if text.to_lowercase().contains("development channels") => "development_channels",
        Standing::Permission(_) => "permission",
        _ => "dialog",
    };
    let options = composer::choice_list(screen).map_or_else(Vec::new, |(options, _)| {
        options
            .iter()
            .take(OPTIONS_MAX)
            .map(|o| composer::excerpt(o, OPTION_CHARS))
            .collect()
    });
    Some(Stop {
        kind: kind.to_string(),
        text: composer::excerpt(&text, TEXT_CHARS),
        options,
    })
}

/// From the dialog's border to its footer, rules and highlight dropped: a moved highlight is one dialog.
fn dialog_of(screen: &str) -> String {
    let plain = composer::plain_lines(screen);
    let lines: Vec<&str> = plain
        .iter()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect();
    let ruled = |l: &str, of: &[char]| l.chars().all(|c| of.contains(&c));
    let from = lines
        .iter()
        .rposition(|l| l.chars().count() >= 8 && ruled(l, &['\u{2500}', '\u{2594}']))
        .map_or(lines.len().saturating_sub(20), |i| i + 1);
    let to = lines[from..]
        .iter()
        .position(|l| l.contains("Esc to cancel"))
        .map_or(lines.len(), |i| from + i + 1);
    lines[from..to]
        .iter()
        .filter(|l| !ruled(l, &['\u{2500}', '\u{254c}', '\u{2594}']))
        .map(|l| l.trim_start_matches('\u{276f}').trim())
        .collect::<Vec<_>>()
        .join("\n")
}

fn banner_kind(line: &str) -> Option<&'static str> {
    let said = line
        .trim_start_matches(|c: char| c.is_whitespace() || GLYPHS.contains(&c))
        .to_lowercase();
    let starts = |p: &str| said.starts_with(p);
    if starts("automatic continue stopped") {
        Some("auto_continue_stopped")
    } else if starts("usage limit reached") || starts("claude usage limit reached") {
        Some("usage_limit")
    } else if starts("please run /login")
        || ((starts("login expired")
            || starts("not logged in")
            || starts("invalid api key")
            || starts("oauth token has expired")
            || starts("api error: 401"))
            && said.contains("/login"))
    {
        Some("login_required")
    } else {
        None
    }
}

fn banner(screen: &str) -> Option<Stop> {
    if composer::turn_running(screen) {
        return None;
    }
    let lines = composer::plain_lines(screen);
    let rules: Vec<usize> = lines
        .iter()
        .enumerate()
        .filter(|(_, l)| {
            let t = l.trim();
            t.chars().count() >= 8 && t.starts_with('\u{2500}')
        })
        .map(|(i, _)| i)
        .collect();
    let above = match rules[..] {
        [.., open, _] => &lines[..open],
        _ => &lines[..],
    };
    above
        .iter()
        .rev()
        .filter(|l| !l.trim().is_empty())
        .take(BANNER_LINES)
        .find_map(|l| {
            banner_kind(l).map(|kind| Stop {
                kind: kind.to_string(),
                text: composer::excerpt(l.trim(), TEXT_CHARS),
                options: Vec::new(),
            })
        })
}

#[cfg(test)]
mod tests;
