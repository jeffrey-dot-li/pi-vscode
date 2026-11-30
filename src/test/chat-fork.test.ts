import assert from "node:assert/strict";
import test from "node:test";
import { pickPromptEntry } from "../chat-fork";

const entries = [
	{ id: "a", text: "hello" },
	{ id: "b", text: "do X" },
	{ id: "c", text: "hello" },
	{ id: "d", text: "do  Y\n" },
];

test("picks the prompt by its position from the newest when the text agrees", () => {
	assert.equal(pickPromptEntry(entries, "do Y", 0)?.id, "d");
	assert.equal(pickPromptEntry(entries, "hello", 1)?.id, "c");
	assert.equal(pickPromptEntry(entries, "hello", 3)?.id, "a");
});

test("falls back to the nearest matching text when positions disagree", () => {
	assert.equal(pickPromptEntry(entries, "do X", 0)?.id, "b");
	assert.equal(pickPromptEntry(entries, "hello", 0)?.id, "c");
});

test("returns nothing without a match", () => {
	assert.equal(pickPromptEntry(entries, "nope", 0), undefined);
	assert.equal(pickPromptEntry([], "x", 0), undefined);
});
