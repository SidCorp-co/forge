//! What a box holds about an adopted session beyond the watch (ISS-2408): the managed opt-in, the
//! launch it is started again from, and each stop and act Forge has not yet been told of.

use super::*;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Managed {
    pub holder: String,
    pub alert_after_ms: i64,
    /// Stop kind to the option that answers it; a kind not named is only alerted.
    pub answers: Vec<(String, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StopRow {
    pub first_seen_at: i64,
    pub kind: String,
    pub text: String,
    pub options: Vec<String>,
    pub cleared_at: Option<i64>,
    pub answered: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActRow {
    pub act: String,
    pub at: i64,
    pub detail: String,
}

const PER_NAME: [&str; 5] = [
    "adopted_launch",
    "adopted_managed",
    "adopted_stops",
    "adopted_acts",
    "adopted_restarts",
];

fn json<T: serde::de::DeserializeOwned + Default>(raw: &str) -> T {
    serde_json::from_str(raw).unwrap_or_default()
}

impl Ledger {
    pub fn set_launch(&self, name: &str, spec: &str) -> Result<()> {
        self.conn
            .execute(
                "INSERT OR REPLACE INTO adopted_launch (name, spec) VALUES (?1, ?2)",
                params![name, spec],
            )
            .map_err(sql_err)?;
        Ok(())
    }

    pub fn launch(&self, name: &str) -> Result<Option<String>> {
        self.conn
            .query_row(
                "SELECT spec FROM adopted_launch WHERE name = ?1",
                params![name],
                |r| r.get(0),
            )
            .optional()
            .map_err(sql_err)
    }

    pub fn manage(&self, name: &str, m: &Managed) -> Result<()> {
        let answers = serde_json::to_string(&m.answers).unwrap_or_default();
        self.conn
            .execute(
                "INSERT OR REPLACE INTO adopted_managed (name, holder, alert_after_ms, answers)
                 VALUES (?1, ?2, ?3, ?4)",
                params![name, m.holder, m.alert_after_ms, answers],
            )
            .map_err(sql_err)?;
        Ok(())
    }

    /// Back to watch only.
    pub fn unmanage(&self, name: &str) -> Result<()> {
        self.conn
            .execute("DELETE FROM adopted_managed WHERE name = ?1", params![name])
            .map_err(sql_err)?;
        Ok(())
    }

    pub fn managed(&self, name: &str) -> Result<Option<Managed>> {
        self.conn
            .query_row(
                "SELECT holder, alert_after_ms, answers FROM adopted_managed WHERE name = ?1",
                params![name],
                |r| {
                    Ok(Managed {
                        holder: r.get(0)?,
                        alert_after_ms: r.get(1)?,
                        answers: json(&r.get::<_, String>(2)?),
                    })
                },
            )
            .optional()
            .map_err(sql_err)
    }

    /// The stop standing now, `None` for none: a new kind closes the last episode and opens one.
    /// Answers whether anything opened or closed.
    pub fn note_stop(
        &self,
        name: &str,
        stop: Option<(&str, &str, &[String])>,
        now_ms: i64,
    ) -> Result<bool> {
        let open: Option<String> = self
            .conn
            .query_row(
                "SELECT kind FROM adopted_stops WHERE name = ?1 AND cleared_at IS NULL",
                params![name],
                |r| r.get(0),
            )
            .optional()
            .map_err(sql_err)?;
        if open.as_deref() == stop.map(|s| s.0) {
            return Ok(false);
        }
        self.conn
            .execute(
                "UPDATE adopted_stops SET cleared_at = ?2 WHERE name = ?1 AND cleared_at IS NULL",
                params![name, now_ms],
            )
            .map_err(sql_err)?;
        if let Some((kind, text, options)) = stop {
            let options = serde_json::to_string(options).unwrap_or_default();
            self.conn
                .execute(
                    "INSERT OR REPLACE INTO adopted_stops (name, first_seen_at, kind, text, options)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![name, now_ms, kind, text, options],
                )
                .map_err(sql_err)?;
        }
        Ok(true)
    }

    /// Every episode Forge is still owed: those standing, and those closed since it last heard.
    pub fn stops(&self, name: &str) -> Result<Vec<StopRow>> {
        let mut q = self
            .conn
            .prepare(
                "SELECT first_seen_at, kind, text, options, cleared_at, answered
                 FROM adopted_stops WHERE name = ?1 ORDER BY first_seen_at LIMIT 32",
            )
            .map_err(sql_err)?;
        let rows = q
            .query_map(params![name], |r| {
                Ok(StopRow {
                    first_seen_at: r.get(0)?,
                    kind: r.get(1)?,
                    text: r.get(2)?,
                    options: json(&r.get::<_, String>(3)?),
                    cleared_at: r.get(4)?,
                    answered: r.get(5)?,
                })
            })
            .map_err(sql_err)?;
        rows.collect::<rusqlite::Result<_>>().map_err(sql_err)
    }

    pub fn mark_answered(&self, name: &str, first_seen_at: i64) -> Result<()> {
        self.conn
            .execute(
                "UPDATE adopted_stops SET answered = 1 WHERE name = ?1 AND first_seen_at = ?2",
                params![name, first_seen_at],
            )
            .map_err(sql_err)?;
        Ok(())
    }

    pub fn note_act(&self, name: &str, act: &str, at: i64, detail: &str) -> Result<()> {
        self.conn
            .execute(
                "INSERT INTO adopted_acts (name, act, at, detail) VALUES (?1, ?2, ?3, ?4)",
                params![name, act, at, detail],
            )
            .map_err(sql_err)?;
        Ok(())
    }

    pub fn acts(&self, name: &str) -> Result<Vec<ActRow>> {
        let mut q = self
            .conn
            .prepare(
                "SELECT act, at, detail FROM adopted_acts WHERE name = ?1 ORDER BY at LIMIT 32",
            )
            .map_err(sql_err)?;
        let rows = q
            .query_map(params![name], |r| {
                Ok(ActRow {
                    act: r.get(0)?,
                    at: r.get(1)?,
                    detail: r.get(2)?,
                })
            })
            .map_err(sql_err)?;
        rows.collect::<rusqlite::Result<_>>().map_err(sql_err)
    }

    /// Forge holds these: a closed episode and a told act are dropped, a standing one stays.
    pub fn told(&self, name: &str, closed: &[i64], acts: &[ActRow]) -> Result<()> {
        for first_seen_at in closed {
            self.conn
                .execute(
                    "DELETE FROM adopted_stops
                     WHERE name = ?1 AND first_seen_at = ?2 AND cleared_at IS NOT NULL",
                    params![name, first_seen_at],
                )
                .map_err(sql_err)?;
        }
        for a in acts {
            self.conn
                .execute(
                    "DELETE FROM adopted_acts WHERE name = ?1 AND act = ?2 AND at = ?3",
                    params![name, a.act, a.at],
                )
                .map_err(sql_err)?;
        }
        Ok(())
    }

    /// Count this restart, and answer how many the name has had since `since_ms`.
    pub fn restarts_since(&self, name: &str, since_ms: i64) -> Result<i64> {
        self.conn
            .query_row(
                "SELECT count(*) FROM adopted_restarts WHERE name = ?1 AND at >= ?2",
                params![name, since_ms],
                |r| r.get(0),
            )
            .map_err(sql_err)
    }

    pub fn note_restart(&self, name: &str, at: i64) -> Result<()> {
        self.conn
            .execute(
                "INSERT INTO adopted_restarts (name, at) VALUES (?1, ?2)",
                params![name, at],
            )
            .map_err(sql_err)?;
        Ok(())
    }

    /// A restarted session stands in a new pane.
    pub fn repoint(
        &self,
        name: &str,
        socket_path: &str,
        pane_id: &str,
        pane_pid: Option<u32>,
    ) -> Result<()> {
        self.conn
            .execute(
                "UPDATE adopted_sessions SET socket_path = ?2, pane_id = ?3, pane_pid = ?4
                 WHERE name = ?1 AND released_at IS NULL",
                params![name, socket_path, pane_id, pane_pid.map(i64::from)],
            )
            .map_err(sql_err)?;
        Ok(())
    }

    pub(crate) fn drop_managed_state(&self, name: &str) -> Result<()> {
        for table in PER_NAME {
            self.conn
                .execute(
                    &format!("DELETE FROM {table} WHERE name = ?1"),
                    params![name],
                )
                .map_err(sql_err)?;
        }
        Ok(())
    }
}
