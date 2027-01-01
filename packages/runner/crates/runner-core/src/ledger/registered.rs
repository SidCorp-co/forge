//! Agent sessions that are not Claude Code, registered on this box by their owner (ISS-2414): a row
//! says where the session's own files are and whom it serves; the session is never run from here.

use super::*;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Registered {
    pub name: String,
    pub project: String,
    pub manager: String,
    pub program: String,
    pub session_id_file: String,
    pub caller_log: Option<String>,
    pub codex_home: String,
    pub stale_after_ms: i64,
    pub registered_at: i64,
}

fn map_registered(row: &rusqlite::Row<'_>) -> rusqlite::Result<Registered> {
    Ok(Registered {
        name: row.get(0)?,
        project: row.get(1)?,
        manager: row.get(2)?,
        program: row.get(3)?,
        session_id_file: row.get(4)?,
        caller_log: row.get(5)?,
        codex_home: row.get(6)?,
        stale_after_ms: row.get(7)?,
        registered_at: row.get(8)?,
    })
}

impl Ledger {
    /// A name registered again takes the new paths and keeps when it was first registered.
    pub fn register_agent(&self, r: &Registered) -> Result<()> {
        self.conn
            .execute(
                "INSERT INTO registered_agents (name, project, manager, program, session_id_file,
                   caller_log, codex_home, stale_after_ms, registered_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(name) DO UPDATE SET project = ?2, manager = ?3, program = ?4,
                   session_id_file = ?5, caller_log = ?6, codex_home = ?7, stale_after_ms = ?8",
                params![
                    r.name,
                    r.project,
                    r.manager,
                    r.program,
                    r.session_id_file,
                    r.caller_log,
                    r.codex_home,
                    r.stale_after_ms,
                    r.registered_at,
                ],
            )
            .map_err(sql_err)?;
        Ok(())
    }

    pub fn registered_agents(&self) -> Result<Vec<Registered>> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT name, project, manager, program, session_id_file, caller_log, codex_home,
                   stale_after_ms, registered_at FROM registered_agents ORDER BY name",
            )
            .map_err(sql_err)?;
        let rows = stmt
            .query_map([], map_registered)
            .map_err(sql_err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(sql_err)?;
        Ok(rows)
    }

    /// Answers whether a row was there to drop.
    pub fn forget_agent(&self, name: &str) -> Result<bool> {
        let n = self
            .conn
            .execute(
                "DELETE FROM registered_agents WHERE name = ?1",
                params![name],
            )
            .map_err(sql_err)?;
        Ok(n > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_registration_is_kept_updated_by_name_and_forgotten() {
        let led = Ledger::from_conn(Connection::open_in_memory().unwrap()).unwrap();
        let soi = Registered {
            name: "soi".into(),
            project: "galewshot".into(),
            manager: "master".into(),
            program: "codex".into(),
            session_id_file: "/home/dev/work/codex-qa/state/session-id".into(),
            caller_log: Some("/home/dev/work/codex-qa/log/conversation.md".into()),
            codex_home: "/home/dev/.codex".into(),
            stale_after_ms: 3_600_000,
            registered_at: 10,
        };
        led.register_agent(&soi).unwrap();
        led.register_agent(&Registered {
            manager: "owner".into(),
            registered_at: 20,
            ..soi.clone()
        })
        .unwrap();
        let held = led.registered_agents().unwrap();
        assert_eq!(
            held,
            vec![Registered {
                manager: "owner".into(),
                ..soi
            }]
        );
        assert!(led.forget_agent("soi").unwrap());
        assert!(!led.forget_agent("soi").unwrap());
        assert!(led.registered_agents().unwrap().is_empty());
    }
}
