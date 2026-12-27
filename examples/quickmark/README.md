# QuickMark · End-to-End Personal AI Engineering Team Example

A minimal, zero-dependency offline Markdown-to-HTML exporter built to demonstrate the complete workflow across **Termexo Desktop, Termexo Server, and Termexo Fleet**:

1. **GitHub Delivery Import**: Import [issue-42-snapshot.json](./issue-42-snapshot.json) into Delivery to triage both the original issue (mobile horizontal overflow on long code blocks) and follow-up comment `#1842` (spaces and Windows backslashes in image paths).
2. **Multi-Agent Split Panes & Preview**: Implement CSS/path normalization with Claude Code on the left, review & write edge-case tests with Codex CLI on the right, and preview source + exported HTML directly.
3. **Global AI Work Center (`Ctrl+Shift+K`)**: Jump directly to waiting prompts or tasks awaiting review across projects, then jump straight back to your split layout and reading line.
4. **Project Memory & Work Scenes**: Save confirmed conventions (“offline export, preserve original filenames with URL encoding, default to beta releases”) with source excerpts, and save/restore split layouts.
5. **Termexo Server Mobile Queue**: Save `node --test export.test.mjs` as a Common Action, enqueue it from your phone after leaving your desk, and check exit codes & tail logs even after disconnecting.
6. **Termexo Fleet Multi-Node Acceptance**: Verify the same clean Git commit across Windows and Linux nodes, retry only a failing node after fixing, and sign off once every check exits with code `0`.
7. **Delivery Drafts**: Click **Use current HEAD**, link verified receipts, and generate local Markdown drafts for the verification report, `v0.4.1-beta.1` release notes, and Issue #42 reply.
8. **Portable Workflow Templates & Agent History Comparison**: Share [workflow.en.json](./workflow.en.json) (Chinese: [workflow.cn.json](./workflow.cn.json)) between Termexo and Fleet, and review first-pass rate, latency, and actual cost comparisons.

## Run Locally

Requires Node.js 22+ with zero external dependencies and no network access:

```sh
node export.mjs
node --test export.test.mjs
```
