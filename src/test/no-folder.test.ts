import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { noFolderRoot } from "../no-folder";

const home = "/home/me";
const dirs = new Set([home, "/home/me/scratch", "/srv/agents"]);
const isDirectory = (path: string) => dirs.has(path);

test("defaults to the home folder", () => {
	assert.deepEqual(noFolderRoot(undefined, home, isDirectory), { name: "me", path: home });
	assert.deepEqual(noFolderRoot("  ", home, isDirectory), { name: "me", path: home });
	assert.deepEqual(noFolderRoot("~", home, isDirectory), { name: "me", path: home });
});

test("expands ~ and resolves relative paths against home", () => {
	assert.equal(noFolderRoot("~/scratch", home, isDirectory).path, join(home, "scratch"));
	assert.equal(noFolderRoot("scratch", home, isDirectory).path, join(home, "scratch"));
	assert.deepEqual(noFolderRoot("/srv/agents", home, isDirectory), { name: "agents", path: "/srv/agents" });
});

test("falls back to home when the configured folder does not exist", () => {
	assert.equal(noFolderRoot("/nope", home, isDirectory).path, home);
	assert.equal(noFolderRoot(42, home, isDirectory).path, home);
});
