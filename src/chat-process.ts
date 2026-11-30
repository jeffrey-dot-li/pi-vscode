import { EventEmitter } from "node:events";
import { PiRpc, type PiRpcEvent, type PiRpcOptions } from "./chat-rpc";

/**
 * What PiSessionManager needs from a running Pi process. node-pty's IPty already
 * satisfies it; ChatProcess implements it on top of `pi --mode rpc`.
 */
export interface SessionProcess {
	readonly pid: number;
	write(data: string): void;
	kill(signal?: string): void;
	resize(cols: number, rows: number): void;
	onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
}

const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
/** Largest base64 image kept when forwarding messages to the webview. */
const MAX_IMAGE_BASE64 = 10_000_000;

export function stripAnsi(value: unknown): string {
	return typeof value === "string" ? value.replace(ANSI, "") : "";
}

/** Messages the chat process raises for its presentation (statuses, dialogs, editor text). */
export type ChatUiMessage =
	| { type: "statuses"; statuses: Record<string, string> }
	| { type: "widgets"; widgets: Record<string, string[]> }
	| { type: "uiRequest"; request: Record<string, unknown> }
	| { type: "uiResolved"; id: string }
	| { type: "notify"; level: string; message: string }
	| { type: "setInput"; text: string }
	| { type: "insertInput"; text: string };

/**
 * One `pi --mode rpc` process presented in the chat view. Besides the RPC client it
 * keeps the extension UI state (statuses, widgets, open dialogs) so a webview that
 * binds later, or rebinds after switching sessions, can be brought up to date.
 *
 * `write` accepts the same bracketed-paste input the manager sends terminals
 * (agent panels, Add Selection to Prompt): a paste is inserted into the composer and
 * a following carriage return submits it, so those paths work for chat sessions too.
 */
export class ChatProcess extends EventEmitter implements SessionProcess {
	readonly rpc: PiRpc;
	readonly statuses: Record<string, string> = {};
	readonly widgets: Record<string, string[]> = {};
	readonly dialogs = new Map<string, Record<string, unknown>>();
	streaming = false;
	/** Composer text to show once a chat view binds (fork/rewind drafts). */
	pendingDraft: string | undefined;
	private pastePending: string | undefined;
	private writeBuffer = "";

	constructor(options: PiRpcOptions, rpc?: PiRpc) {
		super();
		this.rpc = rpc ?? new PiRpc(options);
		this.rpc.on("event", (event: PiRpcEvent) => this.handleEvent(event));
		this.rpc.on("stderr", (text: string) => this.emit("stderr", text));
		this.rpc.on("exit", ({ code, signal }: { code: number | null; signal: string | null }) => {
			this.streaming = false;
			this.emit("exit", { exitCode: code ?? (signal ? 1 : 0) });
		});
	}

	get pid(): number {
		return this.rpc.pid;
	}

	start(): void {
		this.rpc.start();
	}

	onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void } {
		this.on("exit", listener);
		return { dispose: () => this.off("exit", listener) };
	}

	kill(): void {
		this.rpc.kill();
	}

	resize(): void {
		// Chat sessions have no terminal size.
	}

	write(data: string): void {
		this.writeBuffer += data;
		for (;;) {
			const start = this.writeBuffer.indexOf(PASTE_START);
			if (start >= 0) {
				const end = this.writeBuffer.indexOf(PASTE_END, start);
				if (end < 0) return; // Wait for the rest of the paste.
				this.handleTyped(this.writeBuffer.slice(0, start));
				const text = this.writeBuffer.slice(start + PASTE_START.length, end);
				this.writeBuffer = this.writeBuffer.slice(end + PASTE_END.length);
				this.pastePending = (this.pastePending ?? "") + text;
				this.emit("ui", { type: "insertInput", text } satisfies ChatUiMessage);
				continue;
			}
			this.handleTyped(this.writeBuffer);
			this.writeBuffer = "";
			return;
		}
	}

	/** Keystrokes outside a paste: only Enter means anything (submit the pasted text). */
	private handleTyped(text: string): void {
		if (!text.includes("\r") || this.pastePending === undefined) return;
		const message = this.pastePending;
		this.pastePending = undefined;
		this.emit("ui", { type: "setInput", text: "" } satisfies ChatUiMessage);
		void this.prompt(message).catch((error) => this.emit("ui", { type: "notify", level: "error", message: String(error?.message ?? error) }));
	}

	/** Send a prompt; while Pi is working it is queued as a steering message. */
	async prompt(message: string, images?: unknown[]): Promise<unknown> {
		this.pastePending = undefined;
		const fields: Record<string, unknown> = { message };
		if (images?.length) fields.images = images;
		if (this.streaming) fields.streamingBehavior = "steer";
		return this.rpc.request("prompt", fields);
	}

	request<T = any>(type: string, fields: object = {}, timeoutMs = 0): Promise<T> {
		return this.rpc.request<T>(type, fields, timeoutMs);
	}

	respondUi(response: { id: string; [key: string]: unknown }): void {
		if (!this.dialogs.delete(response.id)) return;
		this.rpc.send({ type: "extension_ui_response", ...response });
	}

	private handleEvent(event: PiRpcEvent): void {
		if (event.type === "extension_ui_request") {
			this.handleUiRequest(event);
			return;
		}
		if (event.type === "agent_start") this.streaming = true;
		else if (event.type === "agent_settled") this.streaming = false;
		const slim = slimEvent(event);
		if (slim) this.emit("event", slim);
	}

	private handleUiRequest(request: PiRpcEvent): void {
		const method = String(request.method);
		switch (method) {
			case "setStatus": {
				const key = String(request.statusKey);
				const text = stripAnsi(request.statusText);
				if (text) this.statuses[key] = text;
				else delete this.statuses[key];
				this.emit("ui", { type: "statuses", statuses: { ...this.statuses } } satisfies ChatUiMessage);
				return;
			}
			case "setWidget": {
				const key = String(request.widgetKey);
				const lines = Array.isArray(request.widgetLines) ? request.widgetLines.map(stripAnsi) : [];
				if (lines.length) this.widgets[key] = lines;
				else delete this.widgets[key];
				this.emit("ui", { type: "widgets", widgets: { ...this.widgets } } satisfies ChatUiMessage);
				return;
			}
			case "notify":
				this.emit("ui", {
					type: "notify",
					level: typeof request.notifyType === "string" ? request.notifyType : "info",
					message: stripAnsi(request.message),
				} satisfies ChatUiMessage);
				return;
			case "set_editor_text":
				this.emit("ui", { type: "setInput", text: typeof request.text === "string" ? request.text : "" } satisfies ChatUiMessage);
				return;
			default:
				if (!DIALOG_METHODS.has(method) || typeof request.id !== "string") return;
				const dialog = {
					...request,
					title: stripAnsi(request.title),
					message: stripAnsi(request.message),
					options: Array.isArray(request.options) ? request.options.map(stripAnsi) : undefined,
				};
				this.dialogs.set(request.id, dialog);
				// Pi resolves timed-out dialogs itself; drop ours so a rebind doesn't resurrect them.
				if (typeof request.timeout === "number" && request.timeout > 0) {
					const id = request.id;
					setTimeout(() => {
						if (this.dialogs.delete(id)) this.emit("ui", { type: "uiResolved", id } satisfies ChatUiMessage);
					}, request.timeout).unref?.();
				}
				this.emit("ui", { type: "uiRequest", request: dialog } satisfies ChatUiMessage);
		}
	}
}

/** Drop bulky fields the webview never uses (system prompts, signatures, cumulative copies). */
export function slimMessage(message: any): any {
	if (!message || typeof message !== "object") return message;
	if (message.role === "system") return { role: "system" };
	const out = { ...message };
	if (Array.isArray(out.content)) {
		out.content = out.content.map((block: any) => {
			if (block?.type === "image") {
				return { type: "image", mimeType: block.mimeType, data: typeof block.data === "string" && block.data.length <= MAX_IMAGE_BASE64 ? block.data : undefined };
			}
			if (block?.type === "thinking") return { type: "thinking", thinking: block.thinking, redacted: block.redacted };
			if (block?.type === "text") return { type: "text", text: block.text };
			if (block?.type === "toolCall") return { type: "toolCall", id: block.id, name: block.name, arguments: block.arguments };
			return block;
		});
	}
	if (message.role === "toolResult") out.details = message.details?.diff ? { diff: message.details.diff } : undefined;
	return out;
}

export function slimMessages(messages: unknown): any[] {
	return (Array.isArray(messages) ? messages : []).filter((m) => m?.role !== "system").map(slimMessage);
}

/** Event as forwarded to the webview, or undefined for events it ignores. */
export function slimEvent(event: PiRpcEvent): PiRpcEvent | undefined {
	switch (event.type) {
		case "message_start":
		case "message_end": {
			const message = event.message as any;
			if (message?.role === "system") return undefined;
			return { ...event, message: slimMessage(message) };
		}
		case "turn_end":
			return { type: "turn_end" };
		case "agent_end":
			return { type: "agent_end", willRetry: event.willRetry };
		default:
			return event;
	}
}
