import assert from "node:assert/strict";
import test from "node:test";
import { closeOpened, MAX_RESTORED_SESSIONS, normalizeViewState, setPinned, setArchived } from "../view-state";

test("treats unusable persisted state as empty", () => {
	assert.deepEqual(normalizeViewState(undefined), { openSessions: [], archivedSessionIds: [] });
	assert.deepEqual(normalizeViewState("nope"), { openSessions: [], archivedSessionIds: [] });
	assert.deepEqual(normalizeViewState({ openSessions: "a", archivedSessionIds: 3 }), {
		openSessions: [],
		archivedSessionIds: [],
	});
});

test("keeps only usable open sessions and caps how many are restored", () => {
	const state = normalizeViewState({
		openSessions: [
			{ id: "a", path: "/tmp/a.jsonl" },
			{ id: "b" },
			{ id: "a", path: "/tmp/duplicate.jsonl" },
			{ id: "  ", path: "/tmp/blank.jsonl" },
			{ id: "c", path: 7 },
			"nope",
			...Array.from({ length: MAX_RESTORED_SESSIONS }, (_, index) => ({ id: `extra-${index}` })),
		],
	});

	assert.deepEqual(state.openSessions.slice(0, 3), [{ id: "a", path: "/tmp/a.jsonl" }, { id: "b" }, { id: "c" }]);
	assert.equal(state.openSessions.length, MAX_RESTORED_SESSIONS);
});

test("keeps the folder of restored sessions for multi-root workspaces", () => {
	const state = normalizeViewState({
		openSessions: [{ id: "a", cwd: "/home/me/tax" }, { id: "b", path: "/tmp/b.jsonl", cwd: "" }, { id: "c", cwd: 3 }],
	});
	assert.deepEqual(state.openSessions, [{ id: "a", cwd: "/home/me/tax" }, { id: "b", path: "/tmp/b.jsonl" }, { id: "c" }]);
});

test("never restores an archived session and keeps focus only on a restored session", () => {
	const archivedFocus = normalizeViewState({
		openSessions: [{ id: "a" }, { id: "archived" }],
		archivedSessionIds: ["archived", "archived", ""],
		focusedSessionId: "archived",
	});
	assert.deepEqual(archivedFocus.openSessions, [{ id: "a" }]);
	assert.deepEqual(archivedFocus.archivedSessionIds, ["archived"]);
	assert.equal(archivedFocus.focusedSessionId, undefined);

	const keptFocus = normalizeViewState({ openSessions: [{ id: "a" }, { id: "b" }], focusedSessionId: "b" });
	assert.equal(keptFocus.focusedSessionId, "b");
});

test("archiving a session drops it from the restored tabs and from focus", () => {
	const state = normalizeViewState({
		openSessions: [{ id: "a" }, { id: "b", path: "/tmp/b.jsonl" }],
		focusedSessionId: "b",
	});

	const archived = setArchived(state, "b", true);
	assert.deepEqual(archived.archivedSessionIds, ["b"]);
	assert.deepEqual(archived.openSessions, [{ id: "a" }]);
	assert.equal(archived.focusedSessionId, undefined);

	const restored = setArchived(archived, "b", false);
	assert.deepEqual(restored.archivedSessionIds, []);
	assert.deepEqual(restored.openSessions, [{ id: "a" }]);
});

test("ignores archive requests without a session id", () => {
	const state = normalizeViewState({ openSessions: [{ id: "a" }] });
	assert.equal(setArchived(state, "", true), state);
	assert.equal(setArchived(state, "   ", true), state);
});

test("persists pins on opened sessions and drops anything that is not literally true", () => {
	const state = normalizeViewState({
		openSessions: [{ id: "a", pinned: true }, { id: "b", pinned: "yes" }, { id: "c" }],
	});
	assert.deepEqual(state.openSessions, [{ id: "a", pinned: true }, { id: "b" }, { id: "c" }]);
});

test("pins, unpins and closes opened sessions by id", () => {
	let state = normalizeViewState({
		openSessions: [{ id: "a", path: "/a.jsonl" }, { id: "b" }],
		focusedSessionId: "b",
	});
	state = setPinned(state, "a", true);
	assert.deepEqual(state.openSessions[0], { id: "a", path: "/a.jsonl", pinned: true });
	state = setPinned(state, "a", false);
	assert.deepEqual(state.openSessions[0], { id: "a", path: "/a.jsonl" });
	assert.equal(setPinned(state, "missing", true).openSessions.length, 2, "unknown ids are ignored");

	state = closeOpened(state, "b");
	assert.deepEqual(state.openSessions, [{ id: "a", path: "/a.jsonl" }]);
	assert.equal(state.focusedSessionId, undefined, "closing the focused session clears focus");
});

test("remembers which sessions use the chat view and drops anything else", () => {
	const state = normalizeViewState({
		openSessions: [
			{ id: "a", view: "chat" },
			{ id: "b", view: "terminal" },
			{ id: "c", view: "nope" },
		],
	});
	assert.deepEqual(state.openSessions, [{ id: "a", view: "chat" }, { id: "b" }, { id: "c" }]);
	assert.deepEqual(setPinned(state, "a", true).openSessions[0], { id: "a", view: "chat", pinned: true });
});
