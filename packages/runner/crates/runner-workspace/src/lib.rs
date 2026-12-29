//! Local workspace management.
//!
//! - `bg_session` — masters and room agents as `claude --bg` sessions on the peer socket (ISS-1268)
//! - `checkout_key` — a checkout's binding and credential found by project id, following a slug rename (ISS-2369)
//! - `worktree`   — git worktree add/remove/list (M2)
//! - `worktree_processes` — who is living in a checkout, ended before it is given
//!   back or named where they cannot be (ISS-1271)
//! - `repo`       — resolve repo path from a binding; optional clone under
//!   `projects_root/<slug>` (M4)
//! - `skill_sync` — server-driven `.claude/skills/<name>/` seeding (ISS-278)
//! - `orientation`— the checkout's orientation in `CLAUDE.local.md` on provision
//! - `orientation_record` — every bound checkout's orientation written at daemon start, and recorded
//! - `record_file` — the versioned JSON records `forge-runner status` reads back
//! - `provision`  — workspace provisioning (clone + skills + .mcp.json) on bind
//! - `plugin_sync`— device-level shared-skill plugin channel (ISS-739)
//! - `plugin_source` — the plugin checkout this runner's panes load in place of the registered one
//! - `refresh`    — fetch + fast-forward before an agent reads the workspace
//! - `repo_cred`  — the credential a repository is configured to push with, named
//!   rather than inherited
//! - `salvage`    — whether a released run's checkout holds work nothing else carries
//! - `trust`      — pre-accept Claude Code's workspace-trust dialog for a checkout
pub mod bg_session;
pub mod checkout_key;
pub mod close_loop;
pub mod composer;
pub mod connectors;
pub mod git_cred;
pub mod git_exclude;
pub mod headroom;
pub mod held_report;
pub mod hook_install;
pub mod master_skill;
pub mod mcp;
pub mod orientation;
pub mod orientation_record;
pub mod pairing;
pub mod plugin_source;
pub mod plugin_sync;
pub mod provision;
pub mod record_file;
pub mod refresh;
pub mod repo_cred;
pub mod salvage;
pub mod scratch_reap;
pub mod skill_sync;
pub mod terminal;
pub mod terminate;
pub mod trust;
pub mod worktree;
pub mod worktree_processes;
pub mod worktree_reap;
