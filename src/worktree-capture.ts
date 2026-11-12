import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

// The block between the markers is copied verbatim into resources/pi-vscode-status.ts,
// which Pi loads on its own and so cannot import from src/. A test keeps them identical.
// BEGIN worktree-capture
/** Untracked files larger than this are left out of rewind checkpoints. */
export const CHECKPOINT_MAX_UNTRACKED_FILE_BYTES = 16 * 1024 * 1024;
/** Untracked files beyond this running total are left out of rewind checkpoints. */
export const CHECKPOINT_MAX_UNTRACKED_TOTAL_BYTES = 256 * 1024 * 1024;
/** Each Git command in a capture is killed after this long. */
export const CHECKPOINT_GIT_TIMEOUT_MS = 60_000;

export interface WorktreeCapture {
	tree: string;
	/** Untracked, non-ignored files left out because of the size limits. */
	skipped: { files: number; bytes: number };
}

/**
 * Captures tracked and untracked, non-ignored files as a Git tree without touching
 * the real index. The temporary index starts as a copy of the real one, so Git's
 * stat cache skips re-hashing unchanged tracked files. Large untracked files (data
 * dumps, build outputs that are not ignored) are skipped instead of being hashed
 * into the object store on every turn; checkpoints omit them consistently, so a
 * rewind neither restores nor deletes them.
 */
export async function captureWorktreeTree(root: string): Promise<WorktreeCapture> {
	const directory = await fs.mkdtemp(join(tmpdir(), "pi-vscode-rewind-"));
	try {
		const index = join(directory, "index");
		const gitIndex = (await runCaptureGit(root, ["rev-parse", "--git-path", "index"])).trim();
		await fs.copyFile(isAbsolute(gitIndex) ? gitIndex : resolve(root, gitIndex), index).catch((error) => {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		});
		const env = { ...process.env, GIT_INDEX_FILE: index };
		await runCaptureGit(root, ["add", "-u"], env);
		const untracked = (await runCaptureGit(root, ["ls-files", "-z", "--others", "--exclude-standard"], env))
			.split("\0")
			.filter(Boolean);
		const included: string[] = [];
		const skipped = { files: 0, bytes: 0 };
		let total = 0;
		for (let start = 0; start < untracked.length; start += 64) {
			const batch = untracked.slice(start, start + 64);
			const sizes = await Promise.all(
				batch.map((path) => fs.lstat(resolve(root, path)).then((stat) => (stat.isFile() ? stat.size : 0), () => 0)),
			);
			batch.forEach((path, offset) => {
				const size = sizes[offset]!;
				if (size > CHECKPOINT_MAX_UNTRACKED_FILE_BYTES || total + size > CHECKPOINT_MAX_UNTRACKED_TOTAL_BYTES) {
					skipped.files++;
					skipped.bytes += size;
					return;
				}
				total += size;
				included.push(path);
			});
		}
		if (included.length) {
			const pathspecs = join(directory, "pathspecs");
			await fs.writeFile(pathspecs, `${included.join("\0")}\0`);
			await runCaptureGit(
				root,
				["--literal-pathspecs", "add", `--pathspec-from-file=${pathspecs}`, "--pathspec-file-nul"],
				env,
			);
		}
		return { tree: (await runCaptureGit(root, ["write-tree"], env)).trim(), skipped };
	} finally {
		await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
	}
}

function runCaptureGit(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> {
	return new Promise((resolvePromise, reject) => {
		execFile(
			"git",
			args,
			{ cwd, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: CHECKPOINT_GIT_TIMEOUT_MS, killSignal: "SIGKILL" },
			(error, stdout, stderr) => {
				if (error) {
					const timedOut = (error as { killed?: boolean }).killed === true;
					reject(new Error(timedOut ? `git ${args[0]} timed out` : String(stderr).trim() || error.message));
					return;
				}
				resolvePromise(String(stdout));
			},
		);
	});
}
// END worktree-capture
