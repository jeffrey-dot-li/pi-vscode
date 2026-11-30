/**
 * A stand-in for `pi --mode rpc` used by the chat tests: answers a few commands,
 * echoes prompts back as events, and exits when stdin closes.
 */
export const FAKE_PI_RPC = String.raw`
let buffer = "";
const out = (record) => process.stdout.write(JSON.stringify(record) + "\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	buffer += chunk;
	let index;
	while ((index = buffer.indexOf("\n")) >= 0) {
		const line = buffer.slice(0, index);
		buffer = buffer.slice(index + 1);
		const command = JSON.parse(line);
		const reply = (data) => out({ id: command.id, type: "response", command: command.type, success: true, data });
		switch (command.type) {
			case "get_state":
				reply({ sessionFile: "/tmp/fake.jsonl", sessionId: "fake", isStreaming: false });
				break;
			case "fail":
				out({ id: command.id, type: "response", command: "fail", success: false, error: "nope" });
				break;
			case "prompt":
				reply({ disposition: "started" });
				out({ type: "agent_start" });
				out({ type: "message_start", message: { role: "user", content: command.message, streamingBehavior: command.streamingBehavior } });
				out({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "line\u2028sep" } });
				out({ type: "extension_ui_request", id: "s1", method: "setStatus", statusKey: "k", statusText: "\u001b[2mbusy\u001b[22m" });
				out({ type: "extension_ui_request", id: "d1", method: "select", title: "\u001b[1mAllow?\u001b[0m", options: ["Allow", "Block"] });
				break;
			case "settle":
				reply({});
				out({ type: "agent_settled", aborted: false });
				break;
			case "hang":
				break;
			default:
				reply({ echo: command });
		}
	}
});
process.stdin.on("end", () => process.exit(0));
`;
