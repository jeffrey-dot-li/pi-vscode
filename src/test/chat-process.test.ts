import assert from "node:assert/strict";
import test from "node:test";
import { ChatProcess, slimEvent, slimMessage, slimMessages, stripAnsi, type ChatUiMessage } from "../chat-process";
import type { PiRpcEvent } from "../chat-rpc";
import { FAKE_PI_RPC } from "./fake-pi-rpc";

function fakeChat(): ChatProcess {
	const chat = new ChatProcess({ file: process.execPath, args: ["-e", FAKE_PI_RPC], cwd: process.cwd(), env: process.env });
	chat.start();
	return chat;
}

function nextEvent(chat: ChatProcess, type: string): Promise<PiRpcEvent> {
	return new Promise((resolve) => {
		const listener = (event: PiRpcEvent) => {
			if (event.type !== type) return;
			chat.off("event", listener);
			resolve(event);
		};
		chat.on("event", listener);
	});
}

test("a bracketed paste goes to the composer and Enter submits it, like a terminal", async (t) => {
	const chat = fakeChat();
	t.after(() => chat.kill());
	const ui: ChatUiMessage[] = [];
	chat.on("ui", (message: ChatUiMessage) => ui.push(message));
	const userMessage = nextEvent(chat, "message_start");
	chat.write("\x1b[200~/path/file.ts:3-5 ");
	assert.deepEqual(ui, [], "waits for the end of the paste");
	chat.write("explain\x1b[201~");
	assert.deepEqual(ui, [{ type: "insertInput", text: "/path/file.ts:3-5 explain" }]);
	chat.write("\r");
	const started = await userMessage;
	assert.equal((started.message as any).content, "/path/file.ts:3-5 explain");
	assert.ok((ui as ChatUiMessage[]).some((message) => message.type === "setInput" && message.text === ""), "composer cleared on submit");
});

test("tracks streaming, steers while busy, strips ANSI from statuses, and round-trips dialogs", async (t) => {
	const chat = fakeChat();
	t.after(() => chat.kill());
	const ui: ChatUiMessage[] = [];
	chat.on("ui", (message: ChatUiMessage) => ui.push(message));
	const first = nextEvent(chat, "message_update");
	await chat.prompt("hello");
	const update = await first;
	assert.equal((update.assistantMessageEvent as any).delta, "line\u2028sep");
	assert.equal(chat.streaming, true);
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.deepEqual(chat.statuses, { k: "busy" });
	assert.equal(chat.dialogs.size, 1);
	const dialog = ui.find((message) => message.type === "uiRequest") as Extract<ChatUiMessage, { type: "uiRequest" }>;
	assert.equal(dialog.request.title, "Allow?");

	const steer = nextEvent(chat, "message_start");
	await chat.prompt("also this");
	assert.equal(((await steer).message as any).streamingBehavior, "steer");

	chat.respondUi({ id: "d1", value: "Block" });
	assert.equal(chat.dialogs.size, 0);
	chat.respondUi({ id: "d1", value: "again" }); // ignored: already answered
	await chat.request("settle");
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(chat.streaming, false);

	const exit = new Promise<{ exitCode: number }>((resolve) => chat.onExit(resolve));
	chat.kill();
	assert.equal((await exit).exitCode, 0);
});

test("slims messages for the webview", () => {
	assert.deepEqual(slimMessage({ role: "system", content: "huge prompt" }), { role: "system" });
	const assistant = slimMessage({
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "hm", thinkingSignature: "sig" },
			{ type: "text", text: "hi", textSignature: "sig" },
			{ type: "toolCall", id: "1", name: "read", arguments: { path: "a" }, thoughtSignature: "sig" },
		],
	});
	assert.deepEqual(assistant.content, [
		{ type: "thinking", thinking: "hm", redacted: undefined },
		{ type: "text", text: "hi" },
		{ type: "toolCall", id: "1", name: "read", arguments: { path: "a" } },
	]);
	const tool = slimMessage({ role: "toolResult", content: [{ type: "image", mimeType: "image/png", data: "AAAA" }], details: { diff: "+x", other: 1 } });
	assert.deepEqual(tool.details, { diff: "+x" });
	assert.equal(tool.content[0].data, "AAAA");
	assert.equal(slimMessage({ role: "toolResult", content: [], details: { big: 1 } }).details, undefined);
	assert.deepEqual(slimMessages([{ role: "system" }, { role: "user", content: "q" }]), [{ role: "user", content: "q" }]);
	assert.equal(slimEvent({ type: "message_start", message: { role: "system" } }), undefined);
	assert.deepEqual(slimEvent({ type: "agent_end", messages: [1, 2, 3], willRetry: false }), { type: "agent_end", willRetry: false });
	assert.equal(stripAnsi("\x1b[38;5;1mred\x1b[39m"), "red");
});
