use super::{lock_recovering_database, unix_timestamp_millis, DatabaseError, WorkspaceDatabase};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub(super) fn migrate(db: &Connection) -> Result<(), DatabaseError> {
    db.execute_batch(include_str!("../../migrations/0015_todo_deliveries.sql"))?;
    if !db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('todo_snapshots') WHERE name = 'revision')",
        [],
        |row| row.get::<_, bool>(0),
    )? {
        db.execute_batch(include_str!(
            "../../migrations/0016_todo_snapshot_revision.sql"
        ))?;
    }
    // Only settled history is disposable. An old uncertain delivery must still block retries.
    db.execute(
        "DELETE FROM todo_deliveries WHERE rowid IN (
        SELECT id FROM (SELECT rowid AS id, created_at,
            row_number() OVER (PARTITION BY task_id ORDER BY created_at DESC, rowid DESC) AS n
            FROM todo_deliveries WHERE state IN ('delivered','failed'))
        WHERE n > 20 OR created_at < ?1)",
        [unix_timestamp_millis() - 30 * 86_400_000],
    )?;
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum BoardWrite {
    Saved {
        revisions: Vec<i64>,
    },
    Conflict {
        workspace_id: String,
        snapshot: Option<Value>,
        revision: i64,
    },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Delivery {
    pub operation_id: String,
    pub workspace_id: String,
    pub task_id: String,
    pub terminal_id: String,
    pub runtime_revision: i64,
    pub content_hash: String,
    pub expected_revision: Option<i64>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Claim {
    Claimed { created_at: i64 },
    Duplicate { state: String },
    Busy { operation_id: String },
    Conflict,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenDelivery {
    pub operation_id: String,
    pub workspace_id: String,
    pub task_id: String,
    pub terminal_id: String,
    pub runtime_revision: i64,
    pub created_at: i64,
    pub state: String,
}

fn revision(db: &Connection, id: &str) -> rusqlite::Result<i64> {
    Ok(db
        .query_row(
            "SELECT revision FROM todo_snapshots WHERE workspace_id=?1",
            [id],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(0))
}

impl WorkspaceDatabase {
    /// Called once by the host, never when another browser attaches to it.
    pub fn recover_interrupted_deliveries(&self) -> Result<(), DatabaseError> {
        let db = lock_recovering_database(&self.connection);
        db.execute(
            "UPDATE todo_deliveries SET state='unconfirmed', settled_at=?1 WHERE state='claimed'",
            [unix_timestamp_millis()],
        )?;
        Ok(())
    }

    /// A socket can disappear at any point after claiming. Do not release a
    /// different socket's claim, or downgrade an acknowledgement that won the race.
    pub fn interrupt_todo_delivery(&self, id: &str) -> Result<bool, DatabaseError> {
        let db = lock_recovering_database(&self.connection);
        Ok(db.execute(
            "UPDATE todo_deliveries SET state='unconfirmed', settled_at=?2
             WHERE operation_id=?1 AND state='claimed'",
            params![id, unix_timestamp_millis()],
        )? == 1)
    }

    #[cfg(test)]
    pub fn save_boards(
        &self,
        boards: &[(&str, &Value, Option<i64>)],
    ) -> Result<BoardWrite, DatabaseError> {
        self.save_boards_with_confirmation(boards, None)
    }

    /// Save all boards atomically so a child cannot appear without its parent reference.
    /// Manual resend also closes the exact uncertain operation. A stale confirmation
    /// cannot release a live claim or a newer edit.
    pub fn save_boards_with_confirmation(
        &self,
        boards: &[(&str, &Value, Option<i64>)],
        confirmed_operation_id: Option<&str>,
    ) -> Result<BoardWrite, DatabaseError> {
        let mut db = lock_recovering_database(&self.connection);
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut revisions = Vec::with_capacity(boards.len());
        for &(id, board, expected) in boards {
            let current = revision(&tx, id)?;
            let mut conflict = expected.is_some_and(|value| value != current);
            if let Some(operation_id) = confirmed_operation_id.filter(|_| !conflict) {
                let task_id = board["tasks"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|task| {
                        task["promptOperationId"] == operation_id
                            && task["promptDeliveryState"] == "failed"
                    })
                    .and_then(|task| task["id"].as_str());
                conflict = boards.len() != 1 || expected.is_none() || tx.execute(
                    "UPDATE todo_deliveries SET state='failed',settled_at=?4
                     WHERE operation_id=?1 AND workspace_id=?2 AND task_id=?3 AND state='unconfirmed'",
                    params![operation_id,id,task_id,unix_timestamp_millis()],
                )? != 1;
            }
            if conflict {
                let document: Option<String> = tx
                    .query_row(
                        "SELECT snapshot_json FROM todo_snapshots WHERE workspace_id=?1",
                        [id],
                        |row| row.get(0),
                    )
                    .optional()?;
                return Ok(BoardWrite::Conflict {
                    workspace_id: id.into(),
                    snapshot: document
                        .map(|json| serde_json::from_str(&json))
                        .transpose()?,
                    revision: current,
                });
            }
            tx.execute(
                "INSERT INTO todo_snapshots (workspace_id,snapshot_json,updated_at,revision)
                VALUES (?1,?2,?3,?4) ON CONFLICT(workspace_id) DO UPDATE SET
                snapshot_json=excluded.snapshot_json,updated_at=excluded.updated_at,revision=excluded.revision",
                params![id, serde_json::to_string(board)?, unix_timestamp_millis(), current+1],
            )?;
            revisions.push(current + 1);
        }
        tx.commit()?;
        Ok(BoardWrite::Saved { revisions })
    }

    pub fn claim_todo_delivery(&self, delivery: &Delivery) -> Result<Claim, DatabaseError> {
        let mut db = lock_recovering_database(&self.connection);
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(state) = tx
            .query_row(
                "SELECT state FROM todo_deliveries WHERE operation_id=?1",
                [&delivery.operation_id],
                |row| row.get(0),
            )
            .optional()?
        {
            return Ok(Claim::Duplicate { state });
        }
        if let Some(operation_id) = tx.query_row("SELECT operation_id FROM todo_deliveries WHERE task_id=?1 AND state IN ('claimed','unconfirmed')",
            [&delivery.task_id], |row|row.get(0)).optional()? {
            return Ok(Claim::Busy { operation_id });
        }
        if let Some(expected) = delivery.expected_revision {
            if revision(&tx, &delivery.workspace_id)? != expected {
                return Ok(Claim::Conflict);
            }
        }
        let created_at = unix_timestamp_millis();
        tx.execute("INSERT INTO todo_deliveries
            (operation_id,workspace_id,task_id,terminal_id,runtime_revision,content_hash,state,created_at)
            VALUES (?1,?2,?3,?4,?5,?6,'claimed',?7)", params![delivery.operation_id,delivery.workspace_id,
            delivery.task_id,delivery.terminal_id,delivery.runtime_revision,delivery.content_hash,created_at])?;
        tx.commit()?;
        Ok(Claim::Claimed { created_at })
    }

    /// Only positive evidence may resolve an interrupted send here. A late failure
    /// cannot release it: user review must also update the board in the same transaction.
    pub fn settle_todo_delivery(&self, id: &str, state: &str) -> Result<bool, DatabaseError> {
        let db = lock_recovering_database(&self.connection);
        let count = db.execute(
            "UPDATE todo_deliveries SET state=?2,settled_at=?3 WHERE operation_id=?1 AND
             (state='claimed' OR state=?2 OR (state='unconfirmed' AND ?2='delivered'))
             AND ?2 IN ('failed','delivered','unconfirmed')",
            params![id, state, unix_timestamp_millis()],
        )?;
        Ok(count == 1)
    }

    pub fn list_open_todo_deliveries(&self) -> Result<Vec<OpenDelivery>, DatabaseError> {
        let db = lock_recovering_database(&self.connection);
        let mut statement = db.prepare(
            "SELECT operation_id,workspace_id,task_id,terminal_id,runtime_revision,created_at,state
             FROM todo_deliveries WHERE state IN ('claimed','unconfirmed')",
        )?;
        let deliveries = statement
            .query_map([], |row| {
                Ok(OpenDelivery {
                    operation_id: row.get(0)?,
                    workspace_id: row.get(1)?,
                    task_id: row.get(2)?,
                    terminal_id: row.get(3)?,
                    runtime_revision: row.get(4)?,
                    created_at: row.get(5)?,
                    state: row.get(6)?,
                })
            })?
            .collect::<Result<_, _>>()?;
        Ok(deliveries)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::{Arc, Barrier};

    fn delivery(id: &str) -> Delivery {
        Delivery {
            operation_id: id.into(),
            workspace_id: "w".into(),
            task_id: "task".into(),
            terminal_id: "terminal".into(),
            runtime_revision: 1,
            content_hash: "hash".into(),
            expected_revision: None,
        }
    }

    #[test]
    fn repeated_claims_and_late_settlements_do_not_replay() {
        let db = WorkspaceDatabase::open(":memory:".into()).unwrap();
        assert!(matches!(
            db.claim_todo_delivery(&delivery("a")).unwrap(),
            Claim::Claimed { .. }
        ));
        assert!(matches!(
            db.claim_todo_delivery(&delivery("a")).unwrap(),
            Claim::Duplicate { .. }
        ));
        assert!(db.settle_todo_delivery("a", "unconfirmed").unwrap());
        assert!(matches!(
            db.claim_todo_delivery(&delivery("b")).unwrap(),
            Claim::Busy { .. }
        ));
        assert_eq!(db.list_open_todo_deliveries().unwrap().len(), 1);
        assert!(db.settle_todo_delivery("a", "delivered").unwrap());
        assert!(!db.settle_todo_delivery("a", "failed").unwrap());
        assert!(matches!(
            db.claim_todo_delivery(&delivery("a")).unwrap(),
            Claim::Duplicate { .. }
        ));
        assert!(matches!(
            db.claim_todo_delivery(&delivery("b")).unwrap(),
            Claim::Claimed { .. }
        ));
    }

    #[test]
    fn a_late_failure_cannot_release_an_interrupted_send() {
        let db = WorkspaceDatabase::open(":memory:".into()).unwrap();
        db.claim_todo_delivery(&delivery("before-write")).unwrap();
        assert!(db.settle_todo_delivery("before-write", "failed").unwrap());
        assert!(matches!(
            db.claim_todo_delivery(&delivery("interrupted")).unwrap(),
            Claim::Claimed { .. }
        ));
        assert!(db.interrupt_todo_delivery("interrupted").unwrap());
        assert!(!db.settle_todo_delivery("interrupted", "failed").unwrap());
        assert!(matches!(
            db.claim_todo_delivery(&delivery("late-retry")).unwrap(),
            Claim::Busy { operation_id } if operation_id == "interrupted"
        ));
        assert!(db.settle_todo_delivery("interrupted", "delivered").unwrap());
    }

    #[test]
    fn manual_recovery_is_atomic_and_cannot_release_a_live_or_different_claim() {
        let db = WorkspaceDatabase::open(":memory:".into()).unwrap();
        let other = Delivery {
            task_id: "other".into(),
            ..delivery("b")
        };
        db.claim_todo_delivery(&delivery("a")).unwrap();
        db.claim_todo_delivery(&other).unwrap();
        let board =
            json!({"tasks":[{"id":"task","promptOperationId":"a","promptDeliveryState":"failed"}]});
        let confirm = |rev| {
            db.save_boards_with_confirmation(&[("w", &board, Some(rev))], Some("a"))
                .unwrap()
        };
        assert!(matches!(confirm(0), BoardWrite::Conflict { .. }));
        assert!(db.interrupt_todo_delivery("a").unwrap());
        assert!(!db.interrupt_todo_delivery("a").unwrap());
        assert!(matches!(confirm(9), BoardWrite::Conflict { .. }));
        assert_eq!(db.list_open_todo_deliveries().unwrap().len(), 2);
        assert!(matches!(confirm(0), BoardWrite::Saved { .. }));
        assert!(matches!(confirm(0), BoardWrite::Conflict { .. }));
        assert!(matches!(confirm(1), BoardWrite::Conflict { .. }));
        let claims = db.list_open_todo_deliveries().unwrap();
        assert_eq!(claims.len(), 1);
        assert_eq!(claims[0].operation_id, "b");
        assert_eq!(claims[0].state, "claimed");
        assert!(db.settle_todo_delivery("b", "delivered").unwrap());
        assert!(!db.interrupt_todo_delivery("b").unwrap());
    }

    #[test]
    fn independent_connections_cannot_both_claim_a_task() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("test.db");
        let barrier = Arc::new(Barrier::new(2));
        let handles = ["a", "b"].map(|id| {
            let db = WorkspaceDatabase::open(file.clone()).unwrap();
            let gate = barrier.clone();
            std::thread::spawn(move || {
                gate.wait();
                db.claim_todo_delivery(&delivery(id)).unwrap()
            })
        });
        let results = handles.map(|h| h.join().unwrap());
        assert_eq!(
            results
                .iter()
                .filter(|r| matches!(r, Claim::Claimed { .. }))
                .count(),
            1
        );
        assert_eq!(
            results
                .iter()
                .filter(|r| matches!(r, Claim::Busy { .. }))
                .count(),
            1
        );
    }

    #[test]
    fn conflicting_splits_roll_back_all_boards_and_legacy_writes_increment_revision() {
        let db = WorkspaceDatabase::open(":memory:".into()).unwrap();
        let parent =
            json!({"workspaceId":"p","tasks":[{"childRefs":[{"workspaceId":"w","taskId":"c"}]}]});
        let child = json!({"workspaceId":"w","tasks":[{"parentRef":{"workspaceId":"p","taskId":"t"},"required":false}]});
        db.save_todo_snapshot("p", &parent).unwrap();
        assert!(
            matches!(db.save_boards(&[("w",&child,Some(0)),("p",&child,Some(0))]).unwrap(),
            BoardWrite::Conflict{snapshot:Some(s),revision:1,..} if s==parent)
        );
        assert_eq!(db.list_todo_snapshots().unwrap(), vec![parent.clone()]);
        assert!(
            matches!(db.save_boards(&[("w",&child,Some(0)),("p",&parent,Some(1))]).unwrap(),
            BoardWrite::Saved{revisions} if revisions==vec![1,2])
        );
        assert_eq!(db.list_todo_snapshots().unwrap(), vec![parent, child]);
        let mut stale = delivery("late");
        stale.expected_revision = Some(0);
        assert_eq!(db.claim_todo_delivery(&stale).unwrap(), Claim::Conflict);
    }
}
