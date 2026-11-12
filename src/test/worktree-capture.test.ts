import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { restoreWorktreeSnapshot, worktreeDiffersFromSnapshot } from "../session-actions";
import {
	CHECKPOINT_MAX_UNTRACKED_FILE_BYTES,
	CHECKPOINT_MAX_UNTRACKED_TOTAL_BYTES,
	captureWorktreeTree,
} from "../worktree-capture";

const repository = resolve(__dirname, "..", "..");

test("the Pi-side extension carries an identical copy of the capture code", async () => {
	const block = (text: string) => {
		const start = text.indexOf("// BEGIN worktree-capture");
		const end = text.indexOf("// END worktree-capture");
		assert.ok(start >= 0 && end > start, "markers present");
		return text.slice(start, end);
	};
	const shared = await readFile(join(repository, "src", "worktree-capture.ts"), "utf8");
	const resource = await readFile(join(repository, "resources", "pi-vscode-status.ts"), "utf8");
	assert.equal(block(resource), block(shared));
});

test("captures the same tree as git add -A into an empty index, without touching the real index", async (t) => {
	const root = await repo(t);
	await writeFile(join(root, "a"), "a\n");
	await writeFile(join(root, "b"), "b\n");
	await writeFile(join(root, "gone"), "gone\n");
	await git(root, ["add", "-A"]);
	await git(root, ["commit", "-m", "base"]);
	await writeFile(join(root, "a"), "modified\n");
	await writeFile(join(root, "b"), "staged\n");
	await git(root, ["add", "b"]);
	await writeFile(join(root, "b"), "worktree\n");
	await rm(join(root, "gone"));
	await writeFile(join(root, "intent"), "intent to add\n");
	await git(root, ["add", "-N", "intent"]);
	await writeFile(join(root, "untracked file"), "untracked\n");
	await writeFile(join(root, ".gitignore"), "ignored\n");
	await writeFile(join(root, "ignored"), "ignored\n");
	const statusBefore = await git(root, ["status", "--porcelain=v2"]);

	const capture = await captureWorktreeTree(root);
	assert.deepEqual(capture.skipped, { files: 0, bytes: 0 });
	assert.equal(capture.tree, await legacyTree(root));
	assert.equal(await git(root, ["status", "--porcelain=v2"]), statusBefore, "real index unchanged");
});

test("leaves large untracked files out, and rewinding neither restores nor deletes them", async (t) => {
	const root = await repo(t);
	await writeFile(join(root, "code.txt"), "before\n");
	await git(root, ["add", "-A"]);
	await git(root, ["commit", "-m", "base"]);
	const big = join(root, "data.parquet");
	await writeFile(big, "");
	await truncate(big, CHECKPOINT_MAX_UNTRACKED_FILE_BYTES + 1);
	// Files past the running total are skipped too, even when each one is small.
	const chunk = CHECKPOINT_MAX_UNTRACKED_FILE_BYTES - 1;
	const count = Math.floor(CHECKPOINT_MAX_UNTRACKED_TOTAL_BYTES / chunk) + 1;
	for (let index = 0; index < count; index++) {
		const path = join(root, `shard-${String(index).padStart(3, "0")}`);
		await writeFile(path, "");
		await truncate(path, chunk);
	}
	await writeFile(join(root, "a-notes.txt"), "small\n");

	const capture = await captureWorktreeTree(root);
	assert.deepEqual(capture.skipped, { files: 2, bytes: CHECKPOINT_MAX_UNTRACKED_FILE_BYTES + 1 + chunk });
	const paths = (await git(root, ["ls-tree", "-r", "--name-only", capture.tree])).trim().split("\n");
	assert.ok(paths.includes("a-notes.txt") && paths.includes("shard-000"));
	assert.ok(!paths.includes("data.parquet") && !paths.includes(`shard-${String(count - 1).padStart(3, "0")}`));

	const snapshot = (await git(root, ["commit-tree", capture.tree, "-p", "HEAD", "-m", "checkpoint"])).trim();
	await writeFile(join(root, "code.txt"), "after\n");
	assert.equal(await worktreeDiffersFromSnapshot(root, snapshot), true);
	assert.equal(await restoreWorktreeSnapshot(root, snapshot), true);
	assert.equal(await readFile(join(root, "code.txt"), "utf8"), "before\n");
	assert.equal((await readFile(big)).length, CHECKPOINT_MAX_UNTRACKED_FILE_BYTES + 1, "large file left alone");
	assert.equal(await worktreeDiffersFromSnapshot(root, snapshot), false);
});

async function repo(t: test.TestContext): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "pi-vscode-capture-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	await git(root, ["init"]);
	await git(root, ["config", "user.name", "Pi VS Code Test"]);
	await git(root, ["config", "user.email", "pi-vscode@example.com"]);
	await git(root, ["config", "core.autocrlf", "false"]);
	return root;
}

/** The previous capture: git add -A into an empty temporary index. */
async function legacyTree(root: string): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "pi-vscode-legacy-"));
	try {
		const env = { ...process.env, GIT_INDEX_FILE: join(directory, "index") };
		await git(root, ["add", "-A"], env);
		return (await git(root, ["write-tree"], env)).trim();
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> {
	return new Promise((resolvePromise, reject) => {
		execFile("git", args, { cwd, env, encoding: "utf8" }, (error, stdout, stderr) => {
			if (error) reject(new Error(String(stderr).trim() || error.message));
			else resolvePromise(String(stdout));
		});
	});
}
