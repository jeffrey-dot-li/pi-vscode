# Pi for VS Code

Run [pi coding agent](https://pi.dev) sessions in VS Code. The Secondary Side Bar keeps the workspace's session list and controls; the selected Pi session appears in a native Terminal Editor in a dedicated locked group to the right of your files.

Install from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=EthanChow.pi-coding).

![Pi for VS Code](images/snapshot1.jpg)
![Fork dialog](images/fork.jpg)
![Rewind dialog](images/rewind.jpg)

## Highlights

- **Live status per session.** Each entry shows what Pi is doing: a spinning blue glyph while it works, green when it is waiting for your input, gray when it is stopped. No need to keep a terminal in view to know whether the agent is still going.
- **Native terminal behavior.** Pi uses VS Code's own terminal surface, so terminal keybindings, IME input, find, selection, accessibility, themes, shell keyboard protocols, and user terminal settings follow VS Code directly.
- **Click paths to open files.** ⌘-click (Ctrl on Windows/Linux) any path Pi prints and it opens in the editor at the right line and column. Paths like `src/file.ts:12:3` and paths wrapped across terminal rows work; keyboard-copying wrapped Pi output restores the original line.
- **Session management.** Browse every session for the current workspace in the list, grouped by `Today` / `Yesterday` / `Last 7 Days` / `Last 30 Days` / `Older` / `Archive`. Resume, rename, archive, close, or delete sessions from the list. Right-click a session and pick **Rename** to change its name — the same name Pi's `/name` sets, so it also works while Pi is running. The opened list is remembered per workspace; sessions start when clicked.
- **Fork and rewind sessions.** Right-click a session and pick **Fork** or **Rewind** to branch from, or go back to, any earlier user message. Fork opens the copy in a new tab; Rewind rewinds the session and restarts Pi with the message ready to re-send. Both are disabled while Pi is working. Rewind can also restore files to the state captured before the message — the checkpoint is a Git object in the transcript and never touches the real index; restoring files requires a Git repository. Untracked files that are not ignored are included up to 16 MB each and 256 MB in total; larger ones (datasets, build outputs) are left out, so a rewind neither restores nor deletes them, and Pi shows a one-time notice. Ignore such directories in `.gitignore` or `.git/info/exclude` to keep checkpoints fast.
- **Chat view (opt-in).** Show a session as a chat instead of Pi's terminal UI: rendered Markdown with real headings and tables, syntax-highlighted code with copy buttons, collapsible tool calls with diffs, inline images (including local plots like `![loss](/tmp/loss.png)` and images tools return), and extension dialogs as inline cards. See [Chat view](#chat-view).
- **Audio cue.** A short tone plays when a session goes from working to waiting — so you can start a task, switch away, and get told when it is done or needs input.
- **Agent panels (opt-in).** With the companion Pi package installed, a Pi session can spawn sibling Pi sessions in background tabs and drive them — prompt, wait for completion, list — so one orchestrator can fan reviews out to parallel agents and run fix/verify loops. See [Agent panels](#agent-panels).

## Session list

- **Open sessions, like Open Editors.** The default page lists only *opened* sessions: **Pinned** first, then **Open**. A session becomes opened when you start it, resume it from search, or Pi runs it; every running session is opened (agent-created panels excepted). Hover an entry to **pin** it or **close** it (×). Closing removes it from the list and stops Pi; it stays on disk and in search.
- **Lazy restore.** The opened list persists per workspace across reloads and restarts, but nothing is launched when the window opens: each session starts (`pi --session <file>`) when you click it. Opened sessions that were closed before their first prompt (nothing on disk) are dropped.
- **⌘I** (Ctrl+I elsewhere) in a file editor inserts a reference to the selection into the shown Pi session's prompt and focuses it, without submitting: `/abs/path/file.ts:12-20` for whole lines, `/abs/path/file.ts:12:5-14:3` for partial selections (one-based, end column inclusive), `/abs/path/file.ts:12` for a bare cursor; several selections are space-separated. With no session shown it shows or resumes one like **Pi: Toggle Terminal**. Also in the editor context menu as **Pi: Add Selection to Prompt**.
- **⌘⇧] / ⌘⇧[** (Ctrl+Shift+] / [ elsewhere) move to the next / previous open session while the Pi terminal or the session list has focus, in list order (pinned first), wrapping around; a session that is not running starts. Elsewhere the keys keep their usual meaning. Commands: **Pi: Next Session**, **Pi: Previous Session**.
- **All sessions is its own page.** **Search all sessions** (or **Pi: Search All Sessions**) switches to a page that lists every session for the workspace, opened or not, grouped by date and ordered by last prompt, with a search box. Clicking one opens it and returns to the open list. The back arrow returns too; in the search box, Esc clears the query and a second Esc goes back.
- Entries are ordered by when you last prompted them (most recent first; ties fall back to creation time), ordered by when you last prompted it (most recent first; ties fall back to creation time). The title is the latest `session_info.name` from the session's JSONL transcript; sessions without one show `New Session`.
- **Multi-root workspaces** (`.code-workspace`): the list shows the sessions of every workspace folder, each tagged with its folder name (search matches folder names too). **New session** asks which folder to run Pi in, offering the active editor's folder and then the last folder picked first. Resumed, restored, forked and rewound sessions run in the folder recorded in their transcript, and relative file links resolve against it. Sessions whose folder is not part of the workspace (for example a git worktree elsewhere on disk) are not listed.
- Click an entry to focus its native terminal, recreate a detached terminal with its screen and scrollback intact, or resume it from disk (`pi --session <file>`) if it is not running.
- On the All sessions page, hover a session to see when it was last used and to **Archive** it. Archiving closes it (stopping Pi) and moves it to the `Archive` group. The same button restores it.
- **Delete** asks for confirmation, then stops Pi, closes the tab, and erases the transcript and sidecar directory from `~/.pi/agent/sessions/--<cwd>--/`.
- On the All sessions page, long date groups collapse behind **More**; each group name collapses on click.

## Terminal

- The dedicated group on the right contains one stable native Pi Terminal Editor. Selecting or creating another session rebinds that same terminal to the selected Pi process and restores its screen, without opening or closing an editor tab. VS Code locks the group so opening files continues to use the editor group on the left.
- Agent-created background panels run without opening another Terminal Editor, so they do not replace the session you are currently viewing.
- **Close** uses VS Code's normal terminal/editor close commands. By default this detaches the terminal but leaves Pi running; clicking the session recreates the terminal from a bounded headless-xterm snapshot, including its scrollback, cursor, modes, colours and Kitty keyboard state.
- Set `piAgent.closeBehavior` to `stop` if closing a native terminal should end Pi instead. **Stop Pi** in the session's context menu always ends it.
- A terminal closes itself when its Pi process exits; a non-zero exit shows a warning notification.
- Hold **⌘** (macOS) or **Ctrl** (Windows/Linux) and click a file path or HTTP(S) URL to open it. Source locations such as `src/file.ts:12:3` are honored.

## Chat view

Set `piAgent.sessionView` to `chat` to open new sessions in the chat view, run **Pi: New Chat Session**, or right-click any session and pick **Open in Chat** (**Open in Terminal** switches back). The choice is remembered per session.

- The chat view runs the same session through `pi --mode rpc`, with the same status extension, so the session list, status glyphs, rename, fork, rewind, **Add Selection to Prompt** and agent panels work the same way. Sessions stay ordinary Pi transcripts, so you can resume them in the terminal view or `pi -r`.
- Like the terminal, there is one stable chat editor in the dedicated group: picking another chat session rebinds it. Closing it follows `piAgent.closeBehavior`.
- Hover a prompt for **⑂ Edit in new branch** (fork with the prompt ready to edit) or **↺ Rewind**; hover a reply for **⑂ Branch from here**. While Pi works, Enter queues a steering message and Esc stops it. Up/Down recall earlier prompts.
- Pi's built-in TUI-only commands (`/settings`, `/tree`, ...) and extension UIs that draw their own terminal screens are not available in RPC mode; switch the session to the terminal for those.

## Companion Pi packages

Two optional pi packages extend what Pi sessions can do inside this extension. Each is installed separately, loads in every Pi session, and acts only in sessions started by this extension — in plain terminals they stay inert.

- **[`pi-vscode-fork`](plugins/fork/)** — `pi install npm:pi-vscode-fork`. Adds the `/fork-with-vscode` command: fork the conversation from any earlier user message into a new session tab.
- **[`pi-vscode-panels`](plugins/panels/)** — `pi install npm:pi-vscode-panels`, or `pi install ./plugins/panels` from a repo checkout. Adds panel orchestration tools (below) and the `pi-panels` skill.

### Agent panels

With `pi-vscode-panels` installed, every Pi session gets four tools: `panel_create` (open a sibling Pi in a background tab, optionally with a chosen model, answered once it is ready), `panel_prompt` (submit a prompt to it), `panel_wait` (block until it goes idle — or pass `tabIds` to wait for a whole batch — with stall detection), and `panel_list` (all sessions with their state). The extension host listens for panel requests on the status socket whether or not the package is installed.

Panels share the workspace filesystem, so agents exchange briefs and results through files — e.g. parallel reviewers each writing `review/<topic>/<name>.md`, an orchestrator merging them, a fixer and a verifier looping until clean. The package also bundles the [pi-panels skill](plugins/panels/skills/pi-panels/SKILL.md), a ready-made playbook for that review → human check → fix → verify workflow.

## Use

1. Install and authenticate `pi` so `pi --version` works in VS Code's environment.
2. Open a folder in VS Code.
3. Click the Pi terminal icon in the editor's top-right toolbar (next to Run), or run **Pi: Open** from the Command Palette.

Pi opens its session list in the Secondary Side Bar with the sessions you had open (none are launched until you click one), and offers **New session** to start one.

Select terminal text and press **Ctrl+Shift+C** (Linux/Windows) or **Cmd+C** (macOS) to copy. If the shortcut is forwarded to Pi, check that `terminal.integrated.sendKeybindingsToShell` is `false`. If you have customized `terminal.integrated.commandsToSkipShell`, add `"piAgent.copyTerminalSelection"` to your existing list so VS Code handles the copy shortcut.

## Configuration

| Setting | Default | Description |
| --- | --- | --- |
| `piAgent.command` | `pi` | Executable name or absolute path used to start pi. Leave it as `pi` to auto-detect, including npm's `pi.cmd` shim on Windows; set an absolute path when detection cannot find it. It is an executable path, not a command line; put arguments in `piAgent.commandArgs`. |
| `piAgent.commandArgs` | `[]` | Extra arguments passed to `piAgent.command`, before the ones the extension adds (`--session-id`, `--extension`, ...). Use it for pi flags, or to run pi through a wrapper such as a sandbox (see below). |
| `piAgent.closeBehavior` | `detach` | Keep Pi running and reconstruct its terminal when reopened, or set `stop` to end Pi when its terminal closes. |
| `piAgent.sessionView` | `terminal` | Show new sessions, and sessions resumed from disk, in Pi's terminal UI or in the [chat view](#chat-view). A session switched with **Open in Chat** / **Open in Terminal** keeps its choice. |
| `piAgent.tuiMode` | `regular` | Start Pi with `--tui-mode regular` so the terminal keeps its scrollback, wheel scrolling and native selection/copy. Set `inherit` to use Pi's own `tuiMode` setting instead (fullscreen by default since Pi 1.0, where Pi owns scrolling and selection). |

If pi cannot be found (for example on Windows, where npm installs a `pi.cmd` shim that VS Code must launch through `cmd.exe`), the extension looks it up in `PATH` and in npm's global directory, then asks you to browse for or type the executable path. The choice is saved to `piAgent.command`.

```json
{
  "piAgent.command": "/absolute/path/to/pi"
}
```

To launch pi through a wrapper, such as a sandbox like [nono](https://github.com/nolabs-ai/nono), point `piAgent.command` at the wrapper and end `piAgent.commandArgs` with `pi`; the extension appends its own pi arguments after them:

```json
{
  "piAgent.command": "nono",
  "piAgent.commandArgs": ["run", "--", "pi"]
}
```

## Develop

```bash
npm install
npm test
npm run package
```

`npm run package` increments the patch version before creating the VSIX. Use **Run Extension** in VS Code to launch an Extension Development Host.
