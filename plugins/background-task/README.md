# pi-vscode-background-task

[pi-background-task](https://github.com/ZKiteLM/pi-background-task) (by ZKiteLM, MIT) v0.1.1
with fixes for crashes that took the whole Pi process down. Pi sessions in VS Code are
long-lived, so these surfaced as sessions that "kept dying" while background tasks ran.

It provides the same tools as upstream — `task_start`, `task_status`, `task_logs`,
`task_send`, `task_wait`, `task_kill` — running commands in tmux-backed terminals with
complete logs and completion wake-ups. See the upstream README for the full feature set.

## Fixes over upstream 0.1.1

- **EEXIST on `meta.json` writes.** Temp files were named `<file>.<pid>.<ms>.tmp`, so two
  writes in the same millisecond collided on `open(…, "wx")`. They now get a random suffix.
- **Lost metadata updates.** The registry, notifier and tools did read-modify-write of the
  same `meta.json` concurrently. `TaskStore.updateMeta` is now serialized per file.
- **Unhandled rejections from timers and watchers.** `reconcile()`, `processCompletion()`,
  the status refresh and the completion flush were fire-and-forget (`void promise`); any
  rejection was unhandled and Node terminated Pi. They now catch and log.
- **Double completion notices.** Overlapping completion flushes (timer plus resume) could
  notify a task twice; flushes are serialized and a failed `markNotified` is logged instead of
  thrown.
- **`task_start` schema.** `command` declared `maxLength: 32768`; some OpenAI-compatible
  gateways reject tool schemas over 10000 (`tools[n].parameters: 'maxLength' must not exceed
  10000`), which failed every request in the session. It is now 10000.

Each fix has a regression test in `test/unit/` (persistence and notifier). These fixes are
upstreamable as-is.

## Install

Replace the upstream package if you have it (both register the same tools):

```bash
pi remove npm:pi-background-task   # if installed
pi install ./plugins/background-task
```

Requires `tmux` on `PATH`.

Unlike the other packages here, this one is **not** gated on `PI_VSCODE_STATUS_*`: background
tasks are useful in any Pi session, and gating would silently drop the tools outside VS Code.

## Develop

```bash
cd plugins/background-task
npm install
npm test          # typecheck + unit tests
pi -ne -e ./plugins/background-task --no-session -p "List the tools you have available."
```

The integration tests from upstream (`test/integration/`) need a real tmux:
`PI_BG_INTEGRATION=1 node --import tsx --test test/integration/*.test.ts`.
