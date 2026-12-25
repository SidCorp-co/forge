//! A master this box stopped trying to place, exactly as it rides on the heartbeat
//! (`masterPlacements.stopped`). Core opens a `placement_stopped` master failure for each entry
//! and clears the ones a later beat no longer names (ISS-2234 criterion 5).

use serde::Serialize;

/// The most entries one beat names; `devices/placement-report.ts` refuses a longer list by name.
pub const WIRE_MAX: usize = 50;

/// The longest detail one entry carries, in UTF-16 code units, the unit core counts in.
pub const DETAIL_UNITS: usize = 600;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stopped {
    pub project_id: String,
    pub slug: String,
    /// The master's pane name.
    pub name: String,
    pub attempts: u32,
    /// The io error kind of the last refused start (`ArgumentListTooLong`, `StartRefused`, ...).
    pub error_kind: String,
    /// Unix second of the first failed start of this outage.
    pub first_at: i64,
    /// Unix second of the last failed start.
    pub at: i64,
    pub detail: String,
}

/// What a beat says of this box's masters that could not be started: `stopped` past the bound,
/// `failing` with at least one failed start and still retried. A project is in at most one list
/// (ISS-2259: core alerts on an outage it can read before the bound, not only after it).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
pub struct Report {
    pub stopped: Vec<Stopped>,
    pub failing: Vec<Stopped>,
}

impl Report {
    pub fn is_empty(&self) -> bool {
        self.stopped.is_empty() && self.failing.is_empty()
    }
}

impl Stopped {
    /// `detail` clipped to [`DETAIL_UNITS`] on a character boundary.
    pub fn clipped(mut self) -> Self {
        let mut units = 0;
        let mut end = self.detail.len();
        for (i, c) in self.detail.char_indices() {
            units += c.len_utf16();
            if units > DETAIL_UNITS {
                end = i;
                break;
            }
        }
        self.detail.truncate(end);
        self
    }
}
