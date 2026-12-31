use super::*;

const RULE: &str = "\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}";

fn idle_under(line: &str) -> String {
    format!("\u{25cf} Done.\n{line}\n\n{RULE}\n\u{276f} \n{RULE}\n  ? for shortcuts\n")
}

const ACCOUNT: &str = "This session belongs to another account\n\n  \u{276f} 1. Change login\n    2. Continue\n\nEsc to cancel\n";

#[test]
fn each_line_a_stopped_session_waits_under_reads_as_its_stall_and_an_idle_pane_as_none() {
    for (line, kind) in [
        (
            "  \u{23bf}  Automatic continue stopped \u{b7} your login changed or ended",
            "auto_continue_stopped",
        ),
        ("\u{26a0} Usage limit reached", "usage_limit"),
        ("  \u{23bf}  Please run /login", "login_required"),
        (
            "  \u{23bf}  Login expired \u{b7} Please run /login",
            "login_required",
        ),
    ] {
        let stop = on_screen(&idle_under(line)).unwrap_or_else(|| panic!("{line} read as idle"));
        assert_eq!(stop.kind, kind, "{line}");
        assert!(stalls(&stop.kind));
    }
    assert_eq!(on_screen(&idle_under("Nothing to report.")), None);
    assert_eq!(
        on_screen(&idle_under("if it says Please run /login, sign in")),
        None,
        "a reply quoting the words is not the stop"
    );
}

#[test]
fn a_line_work_has_since_scrolled_past_is_no_stall() {
    let after = "one\ntwo\nthree\nfour\nfive\nsix";
    let screen = idle_under(&format!("Usage limit reached\n{after}"));
    assert_eq!(on_screen(&screen), None);
}

#[test]
fn the_account_switch_dialog_reads_as_a_stall_with_its_options() {
    let stop = on_screen(ACCOUNT).expect("the dialog was not read");
    assert_eq!(stop.kind, "account_switch");
    assert_eq!(stop.options, ["Change login", "Continue"]);
    assert!(stalls(&stop.kind));
}
