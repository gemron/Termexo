-- Desktop-only documents never enter workspace snapshots or the remote event stream.
CREATE TABLE IF NOT EXISTS project_documents (
    workspace_id TEXT NOT NULL,
    project_path TEXT NOT NULL,
    kind TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision > 0),
    body TEXT NOT NULL,
    PRIMARY KEY(workspace_id, kind)
);
