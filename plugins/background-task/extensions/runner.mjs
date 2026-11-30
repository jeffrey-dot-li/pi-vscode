// Runs inside the task's tmux pane: waits for the start signal, runs the command,
// and records result.json. Plain JS (not TypeScript) because tmux starts it with
// plain node, and this package has no build step. Types are in ./types.ts.
import { existsSync, linkSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";

const taskDir = process.argv[2];
if (!taskDir) throw new Error("Task directory argument is required");

const metaPath = join(taskDir, "meta.json");
const resultPath = join(taskDir, "result.json");
const gatePath = join(taskDir, "start.signal");
const cancelPath = join(taskDir, "cancel.json");

/** @type {import("./types.js").TaskMeta} */
const meta = JSON.parse(readFileSync(metaPath, "utf8"));
await waitForGate(gatePath, 10_000);
const startedAt = new Date().toISOString();
/** @type {import("node:child_process").ChildProcess | undefined} */
let child;
let finalized = false;

/** @returns {import("./types.js").CancellationRequest | undefined} */
function cancellation() {
  try {
    return JSON.parse(readFileSync(cancelPath, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * @param {number | null} exitCode
 * @param {NodeJS.Signals | null} signal
 * @param {string} [fallbackReason]
 */
function finalize(exitCode, signal, fallbackReason) {
  if (finalized || existsSync(resultPath)) return;
  finalized = true;
  const cancel = cancellation();
  const status = cancel
    ? cancel.reason === "timed_out"
      ? "timed_out"
      : "cancelled"
    : fallbackReason === "runner terminated"
      ? "interrupted"
    : exitCode === 0
      ? "completed"
      : "failed";
  const reason = cancel?.reason ?? fallbackReason;
  /** @type {import("./types.js").TaskResult} */
  const result = {
    schemaVersion: 1,
    taskId: meta.taskId,
    status,
    exitCode,
    signal,
    startedAt,
    endedAt: new Date().toISOString(),
    ...(reason ? { reason } : {}),
  };
  const temp = `${resultPath}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  try {
    linkSync(temp, resultPath);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EEXIST") throw error;
  } finally {
    unlinkSync(temp);
  }
}

for (const signal of /** @type {const} */ (["SIGTERM", "SIGHUP"])) {
  process.on(signal, () => {
    finalize(null, signal, "runner terminated");
    if (child && !child.killed) child.kill(signal);
    process.exit(128);
  });
}

// The command shares tmux's foreground process group, so terminal Ctrl+C reaches
// both runner and command. Keeping the runner alive lets it persist the result.
process.on("SIGINT", () => undefined);

try {
  child = spawn(meta.shell, ["-lc", meta.command], {
    cwd: meta.cwd,
    env: process.env,
    stdio: "inherit",
  });
  child.once("error", (error) => {
    finalize(null, null, error.message);
    process.exitCode = 1;
  });
  child.once("close", (code, signal) => {
    finalize(code, signal);
    process.exitCode = code ?? (signal ? 128 : 1);
  });
} catch (error) {
  finalize(null, null, error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

/**
 * @param {string} path
 * @param {number} timeoutMs
 */
async function waitForGate(path, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(path)) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for start signal");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
