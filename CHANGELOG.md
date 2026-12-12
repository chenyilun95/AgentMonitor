# Changelog

## 1.0.2 — 2026-12-12

### Fixed

- Send Codex and Claude prompts through standard input so long conversations do
  not exceed the operating system's command-line argument limit (`spawn E2BIG`).
- Preserve recovery context and unfinished requests across process startup
  failures and retries. Clear recovery state only after a successful turn, and
  pause queued work when startup fails.
- Bound inline recovery context and archive full oversized histories locally,
  including tool results and attachments, for the agent to consult.
- Load the complete conversation history in the rewind dialog and select turns
  by stable message ID. Rewinding returns the selected request to the editor and
  no longer restores code by default or truncates the original provider log.
- Prevent overlapping sends and rewinds, deduplicate repeated send requests,
  preserve newer drafts after a failed send, and ignore stale process events and
  history responses from earlier conversation revisions.
- Isolate messages and drafts when switching agent routes, retain global turn
  offsets across pagination, and accept both existing history revision fields
  when upgrading.
- Restrict Wiki page and asset reads to their configured directories, including
  symlink targets and paths with similar directory prefixes.

### Validation

- All 503 tests pass: shared 31, server 296, and client 176. Production builds
  and TypeScript checks also passed.
- Regression coverage for process startup failures, recovery and retries,
  history selection, conversation revisions, and message merging.
- Real process-pipe checks for prompts larger than 500 KB, including Unicode and
  shell-special characters, without invoking installed model CLIs.
