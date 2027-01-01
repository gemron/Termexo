CREATE TABLE IF NOT EXISTS todo_deliveries (
    operation_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    terminal_id TEXT NOT NULL,
    runtime_revision INTEGER NOT NULL,
    content_hash TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('claimed','delivered','unconfirmed','failed')),
    created_at INTEGER NOT NULL,
    settled_at INTEGER
);
CREATE INDEX IF NOT EXISTS todo_deliveries_task ON todo_deliveries(task_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS todo_delivery_open ON todo_deliveries(task_id)
    WHERE state IN ('claimed','unconfirmed');
