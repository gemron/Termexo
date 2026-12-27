//! Local-only, revisioned records. No command in this module is on the remote bridge.
use super::{lock_recovering_database, WorkspaceDatabase};
use crate::runtime::State;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const MAX_BYTES: usize = 2 * 1024 * 1024;
const CONFLICT: &str = "project.documentChanged";
const SCOPE: &str = "project.scopeChanged";
const STORAGE: &str = "project.storageFailed";

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectScope {
    pub workspace_id: String,
    pub project_path: String,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DocumentKind {
    Memory,
    Scenes,
    Delivery,
}

impl DocumentKind {
    fn key(self) -> &'static str {
        match self {
            Self::Memory => "memory",
            Self::Scenes => "scenes",
            Self::Delivery => "delivery",
        }
    }
}

#[derive(Debug, Serialize)]
pub struct Document {
    revision: i64,
    body: Value,
}

fn check(conn: &Connection, scope: &ProjectScope) -> Result<(), String> {
    if scope.project_path.trim().is_empty() || scope.workspace_id.trim().is_empty() {
        return Err(SCOPE.into());
    }
    let found = conn
        .query_row(
            "SELECT 1 FROM workspaces WHERE id=?1 AND project_path=?2",
            params![scope.workspace_id, scope.project_path],
            |_| Ok(()),
        )
        .optional()
        .map_err(|_| STORAGE)?;
    found.ok_or_else(|| SCOPE.to_string())
}

impl WorkspaceDatabase {
    pub(crate) fn check_project_scope(&self, scope: &ProjectScope) -> Result<(), String> {
        check(&lock_recovering_database(&self.connection), scope)
    }

    fn document(&self, scope: &ProjectScope, kind: DocumentKind) -> Result<Document, String> {
        let conn = lock_recovering_database(&self.connection);
        check(&conn, scope)?;
        let row = conn
            .query_row(
                "SELECT project_path, revision, body FROM project_documents
             WHERE workspace_id=?1 AND kind=?2",
                params![scope.workspace_id, kind.key()],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| STORAGE)?;
        let Some((path, revision, raw)) = row else {
            return Ok(Document {
                revision: 0,
                body: Value::Null,
            });
        };
        if path != scope.project_path {
            return Err(SCOPE.into());
        }
        let body = serde_json::from_str(&raw).map_err(|_| STORAGE)?;
        Ok(Document { revision, body })
    }

    fn put_document(
        &self,
        scope: &ProjectScope,
        kind: DocumentKind,
        expected: i64,
        body: Value,
    ) -> Result<i64, String> {
        let raw = serde_json::to_string(&body).map_err(|_| STORAGE)?;
        if body["version"].as_u64() != Some(1) || !body["items"].is_array() || raw.len() > MAX_BYTES
        {
            return Err("project.invalidDocument".into());
        }
        let mut conn = lock_recovering_database(&self.connection);
        let tx = conn.transaction().map_err(|_| STORAGE)?;
        check(&tx, scope)?;
        let changed = if expected == 0 {
            tx.execute(
                "INSERT INTO project_documents (workspace_id,project_path,kind,revision,body)
                         VALUES (?1,?2,?3,1,?4) ON CONFLICT(workspace_id,kind) DO NOTHING",
                params![scope.workspace_id, scope.project_path, kind.key(), raw],
            )
        } else {
            tx.execute(
                "UPDATE project_documents SET body=?4,revision=revision+1
                        WHERE workspace_id=?1 AND project_path=?2 AND kind=?3 AND revision=?5",
                params![
                    scope.workspace_id,
                    scope.project_path,
                    kind.key(),
                    raw,
                    expected
                ],
            )
        }
        .map_err(|_| STORAGE)?;
        if changed != 1 {
            return Err(CONFLICT.into());
        }
        tx.commit().map_err(|_| STORAGE)?;
        Ok(expected + 1)
    }
}

#[crate::runtime::command(async)]
pub fn read_project_document(
    database: State<'_, WorkspaceDatabase>,
    scope: ProjectScope,
    kind: DocumentKind,
) -> Result<Document, String> {
    database.document(&scope, kind)
}

#[crate::runtime::command(async)]
pub fn save_project_document(
    database: State<'_, WorkspaceDatabase>,
    scope: ProjectScope,
    kind: DocumentKind,
    expected: i64,
    body: Value,
) -> Result<i64, String> {
    database.put_document(&scope, kind, expected, body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Mutex;

    fn store() -> (WorkspaceDatabase, ProjectScope) {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE workspaces(id TEXT PRIMARY KEY,project_path TEXT);
            INSERT INTO workspaces VALUES('a','/repo'),('b','/different');",
        )
        .unwrap();
        conn.execute_batch(include_str!("../../migrations/0014_project_documents.sql"))
            .unwrap();
        (
            WorkspaceDatabase {
                connection: Mutex::new(conn),
            },
            ProjectScope {
                workspace_id: "a".into(),
                project_path: "/repo".into(),
            },
        )
    }

    #[test]
    fn opening_an_older_store_adds_project_documents_and_preserves_the_board() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("older.db");
        let db = WorkspaceDatabase::open(file.clone()).unwrap();
        let board = json!({"version":1,"workspaceId":"w","tasks":[],"projects":[]});
        db.save(&serde_json::from_value(json!({
            "id":"w","name":"Workspace","projectPath":"/repo","projectType":"other",
            "activeBranch":"main","favorite":false,"lastOpenedAt":1,"layout":"grid","terminals":[]
        })).unwrap()).unwrap();
        db.save_todo_snapshot("w", &board).unwrap();
        // Reproduce the schema in use immediately before migration 0014.
        db.connection
            .lock()
            .unwrap()
            .execute_batch("DROP TABLE project_documents")
            .unwrap();
        drop(db);
        let scope = ProjectScope {
            workspace_id: "w".into(),
            project_path: "/repo".into(),
        };
        let db = WorkspaceDatabase::open(file.clone()).unwrap();
        assert_eq!(db.list_todo_snapshots().unwrap(), vec![board.clone()]);
        for kind in [
            DocumentKind::Memory,
            DocumentKind::Scenes,
            DocumentKind::Delivery,
        ] {
            assert_eq!(
                db.put_document(&scope, kind, 0, json!({"version":1,"items":[]}))
                    .unwrap(),
                1
            );
        }
        drop(db);
        let db = WorkspaceDatabase::open(file).unwrap();
        assert_eq!(
            db.document(&scope, DocumentKind::Delivery)
                .unwrap()
                .revision,
            1
        );
        assert_eq!(db.list_todo_snapshots().unwrap(), vec![board]);
        db.delete_workspace("w").unwrap();
        assert!(db.document(&scope, DocumentKind::Memory).is_err());
        let left: i64 = db
            .connection
            .lock()
            .unwrap()
            .query_row("SELECT count(*) FROM project_documents", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn local_project_documents_are_scoped_revisioned_and_never_recreate_stale_entries() {
        let (db, scope) = store();
        let k = DocumentKind::Memory;
        let body = json!({"version":1,"items":["confirmed"]});
        assert_eq!(db.document(&scope, k).unwrap().revision, 0);
        assert_eq!(db.put_document(&scope, k, 0, body.clone()).unwrap(), 1);
        assert_eq!(
            db.put_document(&scope, k, 0, body.clone()).unwrap_err(),
            CONFLICT
        );
        assert_eq!(db.document(&scope, k).unwrap().body, body);
        let other = ProjectScope {
            workspace_id: "b".into(),
            project_path: "/different".into(),
        };
        assert!(db.document(&other, k).unwrap().body.is_null());
        let wrong = ProjectScope {
            workspace_id: "b".into(),
            ..scope.clone()
        };
        assert!(db.document(&wrong, k).is_err());
        assert!(db.put_document(&wrong, k, 0, body.clone()).is_err());
        assert_eq!(
            db.document(&scope, DocumentKind::Scenes).unwrap().revision,
            0
        );
        let blank = json!({"version":1,"items":[]});
        assert_eq!(db.put_document(&scope, k, 1, blank.clone()).unwrap(), 2);
        assert_eq!(db.put_document(&scope, k, 1, body).unwrap_err(), CONFLICT);
        assert_eq!(db.document(&scope, k).unwrap().body, blank);
        assert!(db
            .put_document(&scope, k, 2, json!({"version":2,"items":[]}))
            .is_err());
        assert!(db
            .put_document(
                &scope,
                k,
                2,
                json!({"version":1,"items":["x".repeat(MAX_BYTES)]})
            )
            .is_err());
        assert_eq!(db.document(&scope, k).unwrap().revision, 2);
    }
}
