# Changelog

## 0.1.1-vscode.1

Based on [pi-background-task](https://github.com/ZKiteLM/pi-background-task) 0.1.1
(commit c67ac17).

### Fixed

- `meta.json` writes no longer collide on their temp file (`EEXIST`) when two land in the same
  millisecond; that unhandled rejection crashed Pi.
- Concurrent `meta.json` updates are serialized per task, so they no longer overwrite each other.
- Timer and watcher callbacks (`reconcile`, `processCompletion`, status refresh, completion
  flush) catch their errors instead of crashing Pi with an unhandled rejection.
- Completion flushes are serialized, so a task is not announced twice; a failed
  `markNotified` is logged.
- `task_start`'s `command` schema uses `maxLength: 10000` (was 32768), which some
  OpenAI-compatible gateways require.

### Changed

- Packaged like the other `plugins/` (no build step): Pi loads `extensions/index.ts`, and the
  tmux runner is plain JS (`extensions/runner.mjs`).
- The runner starts with `PI_BACKGROUND_TASK_NODE`, else `process.execPath` when that is node,
  else `node` on PATH, so it also works when Pi is a standalone binary.
