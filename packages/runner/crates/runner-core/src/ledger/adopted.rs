//! Sessions this box watches and never started (ISS-2384): a row says where to look, never an
//! ownership; a released row stays until core is told, so it reads `released` rather than dead.

use super::*;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewAdoption {
    pub name: String,
    pub socket: String,
    pub target: String,
    /// what a hook's `$TMUX` carries
    pub socket_path: String,
    /// `%N`, stable for the pane's life whatever its window is renamed to
    pub pane_id: String,
    pub pane_pid: Option<u32>,
    pub session: String,
    pub folder: String,
    pub role: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Adopted {
    pub name: String,
    pub socket: String,
    pub target: String,
    pub socket_path: String,
    pub pane_id: String,
    pub pane_pid: Option<u32>,
    pub session: String,
    pub folder: String,
    pub role: String,
    pub adopted_at: i64,
    pub released_at: Option<i64>,
}

impl Adopted {
    pub fn attach_command(&self) -> String {
        let flag = if self.socket.contains('/') {
            "-S"
        } else {
            "-L"
        };
        format!(
            "tmux {flag} {} attach -t {}",
            quoted(&self.socket),
            quoted(&self.session)
        )
    }
}

fn quoted(word: &str) -> String {
    let plain = !word.is_empty()
        && word
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':' | '%'));
    if plain {
        word.to_string()
    } else {
        format!("'{}'", word.replace('\'', r"'\''"))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AdoptRefusal {
    Invalid(String),
    SocketNotFound {
        socket: String,
        said: String,
    },
    SessionNotFound {
        socket: String,
        target: String,
        said: String,
    },
    /// a pane this box places is watched as that already; an adoption would be a second owner
    PaneIsMaster {
        session: String,
    },
    PaneAlreadyAdopted {
        pane: String,
        by: String,
    },
    NameTaken {
        name: String,
    },
    NotAdopted {
        name: String,
    },
    EventNotAdopted {
        socket: String,
        pane: String,
    },
    EventNotFromPane {
        name: String,
        pane: String,
    },
}

impl AdoptRefusal {
    pub fn code(&self) -> &'static str {
        match self {
            AdoptRefusal::Invalid(_) => "ADOPT_INPUT_INVALID",
            AdoptRefusal::SocketNotFound { .. } => "ADOPT_SOCKET_NOT_FOUND",
            AdoptRefusal::SessionNotFound { .. } => "ADOPT_SESSION_NOT_FOUND",
            AdoptRefusal::PaneIsMaster { .. } => "ADOPT_PANE_IS_MASTER",
            AdoptRefusal::PaneAlreadyAdopted { .. } => "ADOPT_PANE_ALREADY_ADOPTED",
            AdoptRefusal::NameTaken { .. } => "ADOPT_NAME_TAKEN",
            AdoptRefusal::NotAdopted { .. } => "RELEASE_NOT_ADOPTED",
            AdoptRefusal::EventNotAdopted { .. } => "SESSION_NOT_ADOPTED",
            AdoptRefusal::EventNotFromPane { .. } => "SESSION_EVENT_NOT_FROM_PANE",
        }
    }
}

impl std::fmt::Display for AdoptRefusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: ", self.code())?;
        match self {
            AdoptRefusal::Invalid(why) => write!(f, "{why}; nothing was recorded"),
            AdoptRefusal::SocketNotFound { socket, said } => write!(
                f,
                "no tmux server answers on socket `{socket}` ({said}); name the socket the session \
                 runs on (`tmux -L <name> ls` lists it), nothing was recorded"
            ),
            AdoptRefusal::SessionNotFound {
                socket,
                target,
                said,
            } => write!(
                f,
                "the tmux server on `{socket}` holds no session or pane `{target}` ({said}); \
                 `tmux -L {socket} ls` lists what it holds, nothing was recorded"
            ),
            AdoptRefusal::PaneIsMaster { session } => write!(
                f,
                "`{session}` is a session this box places itself (a master, a job or a room \
                 agent), already watched as one; only a session the box did not start is adopted, \
                 nothing was recorded"
            ),
            AdoptRefusal::PaneAlreadyAdopted { pane, by } => write!(
                f,
                "pane {pane} is already adopted as `{by}`; `forge-runner session release {by}` \
                 lets it go first, nothing was recorded"
            ),
            AdoptRefusal::NameTaken { name } => write!(
                f,
                "the name `{name}` already watches another pane; pick another name or release \
                 that one, nothing was recorded"
            ),
            AdoptRefusal::NotAdopted { name } => write!(
                f,
                "no adopted session is named `{name}`; `forge-runner session list` names the ones \
                 this box watches"
            ),
            AdoptRefusal::EventNotAdopted { socket, pane } => write!(
                f,
                "tmux pane {pane} on {socket} is no session this box adopted, so its hook event \
                 was not recorded; `forge-runner session adopt` adopts it"
            ),
            AdoptRefusal::EventNotFromPane { name, pane } => write!(
                f,
                "the event names pane {pane}, adopted as `{name}`, but its process does not run \
                 inside that pane, so it was not recorded"
            ),
        }
    }
}

const SELECT_ADOPTED: &str = "SELECT name, socket, target, socket_path, pane_id, pane_pid, session,
        folder, role, adopted_at, released_at FROM adopted_sessions";

fn map_adopted(row: &rusqlite::Row<'_>) -> rusqlite::Result<Adopted> {
    Ok(Adopted {
        name: row.get(0)?,
        socket: row.get(1)?,
        target: row.get(2)?,
        socket_path: row.get(3)?,
        pane_id: row.get(4)?,
        pane_pid: row
            .get::<_, Option<i64>>(5)?
            .and_then(|p| u32::try_from(p).ok()),
        session: row.get(6)?,
        folder: row.get(7)?,
        role: row.get(8)?,
        adopted_at: row.get(9)?,
        released_at: row.get(10)?,
    })
}

impl Ledger {
    pub fn adopt(
        &mut self,
        new: &NewAdoption,
    ) -> Result<std::result::Result<Adopted, AdoptRefusal>> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sql_err)?;
        let by_name: Option<Adopted> = tx
            .query_row(
                &format!("{SELECT_ADOPTED} WHERE name = ?1 AND released_at IS NULL"),
                params![new.name],
                map_adopted,
            )
            .optional()
            .map_err(sql_err)?;
        if let Some(held) = by_name {
            if held.socket_path == new.socket_path && held.pane_id == new.pane_id {
                return Ok(Err(AdoptRefusal::PaneAlreadyAdopted {
                    pane: new.pane_id.clone(),
                    by: held.name,
                }));
            }
            return Ok(Err(AdoptRefusal::NameTaken {
                name: new.name.clone(),
            }));
        }
        let by_pane: Option<Adopted> = tx
            .query_row(
                &format!(
                    "{SELECT_ADOPTED} WHERE socket_path = ?1 AND pane_id = ?2 AND released_at IS NULL"
                ),
                params![new.socket_path, new.pane_id],
                map_adopted,
            )
            .optional()
            .map_err(sql_err)?;
        if let Some(held) = by_pane {
            return Ok(Err(AdoptRefusal::PaneAlreadyAdopted {
                pane: new.pane_id.clone(),
                by: held.name,
            }));
        }
        let at = now();
        for table in [
            "adopted_launch",
            "adopted_managed",
            "adopted_stops",
            "adopted_acts",
            "adopted_restarts",
        ] {
            tx.execute(
                &format!("DELETE FROM {table} WHERE name = ?1"),
                params![new.name],
            )
            .map_err(sql_err)?;
        }
        tx.execute(
            "INSERT OR REPLACE INTO adopted_sessions
               (name, socket, target, socket_path, pane_id, pane_pid, session, folder, role, adopted_at, released_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL)",
            params![
                new.name,
                new.socket,
                new.target,
                new.socket_path,
                new.pane_id,
                new.pane_pid.map(i64::from),
                new.session,
                new.folder,
                new.role,
                at
            ],
        )
        .map_err(sql_err)?;
        tx.commit().map_err(sql_err)?;
        Ok(Ok(Adopted {
            name: new.name.clone(),
            socket: new.socket.clone(),
            target: new.target.clone(),
            socket_path: new.socket_path.clone(),
            pane_id: new.pane_id.clone(),
            pane_pid: new.pane_pid,
            session: new.session.clone(),
            folder: new.folder.clone(),
            role: new.role.clone(),
            adopted_at: at,
            released_at: None,
        }))
    }

    pub fn release_adopted(
        &self,
        name: &str,
    ) -> Result<std::result::Result<Adopted, AdoptRefusal>> {
        let at = now();
        let n = self
            .conn
            .execute(
                "UPDATE adopted_sessions SET released_at = ?2 WHERE name = ?1 AND released_at IS NULL",
                params![name, at],
            )
            .map_err(sql_err)?;
        if n == 0 {
            return Ok(Err(AdoptRefusal::NotAdopted {
                name: name.to_string(),
            }));
        }
        let row = self
            .conn
            .query_row(
                &format!("{SELECT_ADOPTED} WHERE name = ?1"),
                params![name],
                map_adopted,
            )
            .map_err(sql_err)?;
        Ok(Ok(row))
    }

    pub fn adopted_sessions(&self) -> Result<Vec<Adopted>> {
        let mut stmt = self
            .conn
            .prepare(&format!("{SELECT_ADOPTED} ORDER BY name"))
            .map_err(sql_err)?;
        let rows = stmt
            .query_map([], map_adopted)
            .map_err(sql_err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(sql_err)?;
        Ok(rows)
    }

    pub fn adopted_on_pane(&self, socket_path: &str, pane_id: &str) -> Result<Option<Adopted>> {
        self.conn
            .query_row(
                &format!(
                    "{SELECT_ADOPTED} WHERE socket_path = ?1 AND pane_id = ?2 AND released_at IS NULL"
                ),
                params![socket_path, pane_id],
                map_adopted,
            )
            .optional()
            .map_err(sql_err)
    }

    /// a re-adoption since (same name, released_at unset) is left alone
    pub fn forget_released(&self, name: &str, released_at: i64) -> Result<bool> {
        let n = self
            .conn
            .execute(
                "DELETE FROM adopted_sessions WHERE name = ?1 AND released_at = ?2",
                params![name, released_at],
            )
            .map_err(sql_err)?;
        if n > 0 {
            self.drop_managed_state(name)?;
        }
        Ok(n > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ledger() -> Ledger {
        Ledger::from_conn(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn roto() -> NewAdoption {
        NewAdoption {
            name: "roto".into(),
            socket: "roto".into(),
            target: "roto-crm".into(),
            socket_path: "/tmp/tmux-1000/roto".into(),
            pane_id: "%0".into(),
            pane_pid: Some(4242),
            session: "roto-crm".into(),
            folder: "/home/dev/forge/projects/forge-core".into(),
            role: "ops".into(),
        }
    }

    #[test]
    fn an_adoption_is_recorded_and_answers_its_attach_command() {
        let mut led = ledger();
        let a = led.adopt(&roto()).unwrap().unwrap();
        assert_eq!(a.attach_command(), "tmux -L roto attach -t roto-crm");
        assert_eq!(
            led.adopted_on_pane("/tmp/tmux-1000/roto", "%0").unwrap(),
            Some(a.clone())
        );
        assert_eq!(led.adopted_sessions().unwrap(), vec![a]);
        let by_path = Adopted {
            socket: "/tmp/my sock".into(),
            ..led.adopted_sessions().unwrap()[0].clone()
        };
        assert_eq!(
            by_path.attach_command(),
            "tmux -S '/tmp/my sock' attach -t roto-crm"
        );
    }

    #[test]
    fn a_pane_or_a_name_already_held_is_refused_by_name_and_nothing_recorded() {
        let mut led = ledger();
        led.adopt(&roto()).unwrap().unwrap();
        let again = NewAdoption {
            name: "roto-2".into(),
            ..roto()
        };
        let refused = led.adopt(&again).unwrap().unwrap_err();
        assert_eq!(refused.code(), "ADOPT_PANE_ALREADY_ADOPTED");
        assert!(refused.to_string().contains("`roto`"), "{refused}");
        let other_pane = NewAdoption {
            pane_id: "%7".into(),
            ..roto()
        };
        assert_eq!(
            led.adopt(&other_pane).unwrap().unwrap_err().code(),
            "ADOPT_NAME_TAKEN"
        );
        assert_eq!(led.adopted_sessions().unwrap().len(), 1);
    }

    #[test]
    fn a_release_marks_the_row_until_core_is_told_and_frees_the_pane() {
        let mut led = ledger();
        led.adopt(&roto()).unwrap().unwrap();
        let released = led.release_adopted("roto").unwrap().unwrap();
        let at = released.released_at.expect("the release was not marked");
        assert_eq!(
            led.adopted_on_pane("/tmp/tmux-1000/roto", "%0").unwrap(),
            None
        );
        assert_eq!(
            led.adopted_sessions().unwrap().len(),
            1,
            "the release was dropped before core heard it"
        );
        assert_eq!(
            led.release_adopted("roto").unwrap().unwrap_err().code(),
            "RELEASE_NOT_ADOPTED"
        );
        assert!(led.forget_released("roto", at).unwrap());
        assert!(led.adopted_sessions().unwrap().is_empty());
        led.adopt(&roto())
            .unwrap()
            .expect("a released pane could not be adopted again");
    }
}
