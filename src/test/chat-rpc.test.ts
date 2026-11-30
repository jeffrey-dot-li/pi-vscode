import assert from "node:assert/strict";
import test from "node:test";
import { JsonlDecoder, PiRpc, type PiRpcEvent } from "../chat-rpc";
import { FAKE_PI_RPC } from "./fake-pi-rpc";

function fakePi(): PiRpc {
	const rpc = new PiRpc({ file: process.execPath, args: ["-e", FAKE_PI_RPC], cwd: process.cwd(), env: process.env });
	rpc.start();
	return rpc;
}

test("splits records only on LF, keeping U+2028/U+2029 and CRLF-terminated lines intact", () => {
	const decoder = new JsonlDecoder();
	assert.deepEqual(decoder.push('{"a":"x\u2028y"}\n{"b":'), ['{"a":"x\u2028y"}']);
	assert.deepEqual(decoder.push('1}\r\n\n{"c":"\u2029"}\n'), ['{"b":1}', '{"c":"\u2029"}']);
});

test("reassembles UTF-8 characters split across chunks", () => {
	const decoder = new JsonlDecoder();
	const bytes = Buffer.from('{"t":"héllo 🎉"}\n', "utf8");
	const cut = bytes.indexOf(0xf0) + 2; // inside the emoji
	assert.deepEqual(decoder.push(bytes.subarray(0, cut)), []);
	assert.deepEqual(decoder.push(bytes.subarray(cut)), ['{"t":"héllo 🎉"}']);
});

test("correlates responses by id, rejects failures, and emits other records as events", async (t) => {
	const rpc = fakePi();
	t.after(() => rpc.kill());
	const events: PiRpcEvent[] = [];
	rpc.on("event", (event: PiRpcEvent) => events.push(event));
	const [state, echo] = await Promise.all([rpc.request("get_state"), rpc.request("anything", { x: 1 })]);
	assert.equal(state.sessionId, "fake");
	assert.deepEqual(echo.echo, { x: 1, id: echo.echo.id, type: "anything" });
	await assert.rejects(rpc.request("fail"), /nope/);
	await rpc.request("settle");
	assert.deepEqual(events.map((event) => event.type), ["agent_settled"]);
	const exited = new Promise((resolve) => rpc.once("exit", resolve));
	rpc.kill();
	await exited;
	assert.equal(rpc.exited, true);
});

test("pending requests reject when Pi exits, and later sends report failure", async (t) => {
	const rpc = fakePi();
	t.after(() => rpc.kill());
	await rpc.request("get_state");
	const hanging = rpc.request("hang");
	const timed = rpc.request("hang", {}, 50);
	await assert.rejects(timed, /timed out/);
	rpc.kill();
	await assert.rejects(hanging, /pi exited/);
	await assert.rejects(rpc.request("get_state"), /not running/);
	assert.equal(rpc.send({ type: "x" }), false);
});
