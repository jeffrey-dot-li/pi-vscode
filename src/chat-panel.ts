import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import { extname, isAbsolute, join } from "node:path";
import * as vscode from "vscode";
import { pickPromptEntry } from "./chat-fork";
import { slimMessages, type ChatProcess, type ChatUiMessage } from "./chat-process";
import { listSessionUserMessages } from "./session-actions";
import type { PiRpcEvent } from "./chat-rpc";

/** The parts of a running session the chat view reads; PiSessionManager's sessions satisfy it. */
export interface ChatSessionRef {
	tabId: string;
	sessionId: string;
	cwd: string;
	title: string;
	path?: string;
	leafId?: string;
	chat?: ChatProcess;
}

export interface ChatPresentationHost {
	/** The user closed the chat editor (as opposed to the manager switching it away). */
	closedByUser(session: ChatSessionRef): void;
	historyAction(action: "fork" | "rewind", sessionId: string, entryId: string | undefined, options: { draft: boolean }): Promise<void>;
	rename(sessionId: string): Promise<void>;
	switchView(sessionId: string, view: "terminal" | "chat"): Promise<void>;
	openLink(kind: "file" | "url", target: string, cwd: string): Promise<void>;
	log(message: string): void;
}

const IMAGE_MIME: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	svg: "image/svg+xml",
	bmp: "image/bmp",
	avif: "image/avif",
};
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

/**
 * One stable chat editor, like the shared terminal editor: switching between chat
 * sessions rebinds it to another ChatProcess instead of opening another editor.
 */
export class ChatPresentation implements vscode.Disposable {
	private panel: vscode.WebviewPanel | undefined;
	private bound: ChatSessionRef | undefined;
	private ready = false;
	private readonly queue: object[] = [];
	private processSubscriptions: Array<() => void> = [];
	private closingProgrammatically = false;

	constructor(
		private readonly extensionUri: vscode.Uri,
		private readonly host: ChatPresentationHost,
	) {}

	get session(): ChatSessionRef | undefined {
		return this.bound;
	}

	get viewColumn(): vscode.ViewColumn | undefined {
		return this.panel?.viewColumn;
	}

	get visible(): boolean {
		return Boolean(this.panel);
	}

	get active(): boolean {
		return this.panel?.active === true;
	}

	show(session: ChatSessionRef, viewColumn: vscode.ViewColumn, preserveFocus: boolean): void {
		if (!session.chat) return;
		if (!this.panel) {
			this.panel = vscode.window.createWebviewPanel(
				"piAgent.chat",
				session.title,
				{ viewColumn, preserveFocus },
				{
					enableScripts: true,
					retainContextWhenHidden: true,
					localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "media")],
				},
			);
			this.ready = false;
			this.panel.webview.html = chatHtml(this.panel.webview, this.extensionUri);
			const panel = this.panel;
			panel.webview.onDidReceiveMessage((message: unknown) => void this.receive(message));
			panel.onDidDispose(() => {
				if (this.panel !== panel) return;
				const session = this.bound;
				this.unbind();
				this.panel = undefined;
				this.ready = false;
				if (!this.closingProgrammatically && session) this.host.closedByUser(session);
			});
		} else {
			this.panel.reveal(this.panel.viewColumn ?? viewColumn, preserveFocus);
		}
		if (this.bound !== session) this.bind(session);
		this.panel.title = session.title;
	}

	/** Stop presenting `session` (or whatever is bound) without treating it as a user close. */
	close(session?: ChatSessionRef): void {
		if (!this.panel || (session && this.bound !== session)) return;
		this.closingProgrammatically = true;
		try {
			this.panel.dispose();
		} finally {
			this.closingProgrammatically = false;
		}
	}

	rename(session: ChatSessionRef): void {
		if (this.bound !== session || !this.panel) return;
		this.panel.title = session.title;
		this.post({ type: "meta", title: session.title });
	}

	insert(session: ChatSessionRef, text: string): void {
		if (this.bound !== session) return;
		this.post({ type: "insertInput", text });
	}

	dispose(): void {
		this.close();
	}

	private bind(session: ChatSessionRef): void {
		this.unbind();
		this.bound = session;
		const chat = session.chat!;
		const onEvent = (event: PiRpcEvent) => this.post({ type: "event", event });
		const onUi = (message: ChatUiMessage) => this.post(message);
		const onExit = () => this.post({ type: "process", mode: "stopped" });
		chat.on("event", onEvent);
		chat.on("ui", onUi);
		chat.on("exit", onExit);
		this.processSubscriptions = [
			() => chat.off("event", onEvent),
			() => chat.off("ui", onUi),
			() => chat.off("exit", onExit),
		];
		if (this.ready) void this.sync();
	}

	private unbind(): void {
		for (const off of this.processSubscriptions.splice(0)) off();
		this.bound = undefined;
		this.queue.length = 0;
	}

	private post(message: object): void {
		if (!this.panel) return;
		if (!this.ready) {
			this.queue.push(message);
			return;
		}
		void this.panel.webview.postMessage(message);
	}

	/** Bring the webview up to date with the bound session (first load or rebind). */
	private async sync(): Promise<void> {
		const session = this.bound;
		const chat = session?.chat;
		if (!session || !chat) return;
		const stillBound = () => this.bound === session;
		this.post({ type: "reset", title: session.title, cwd: session.cwd, mode: chat.rpc.exited ? "stopped" : "ready" });
		this.post({ type: "statuses", statuses: { ...chat.statuses } });
		this.post({ type: "widgets", widgets: { ...chat.widgets } });
		try {
			const [state, history] = await Promise.all([chat.request("get_state", {}, 60_000), chat.request("get_messages", {}, 60_000)]);
			if (!stillBound()) return;
			this.post({ type: "state", state: publicState(state, session.cwd) });
			this.post({ type: "history", messages: slimMessages(history?.messages) });
			for (const dialog of chat.dialogs.values()) this.post({ type: "uiRequest", request: dialog });
			if (chat.pendingDraft !== undefined) {
				this.post({ type: "setInput", text: chat.pendingDraft });
				chat.pendingDraft = undefined;
			}
		} catch (error) {
			if (stillBound()) this.post({ type: "error", message: errorMessage(error) });
			return;
		}
		await this.refreshMeta(session);
	}

	private async refreshMeta(session: ChatSessionRef): Promise<void> {
		const chat = session.chat;
		if (!chat) return;
		const [commands, models, levels] = await Promise.allSettled([
			chat.request("get_commands"),
			chat.request("get_available_models"),
			chat.request("get_available_thinking_levels"),
		]);
		if (this.bound !== session) return;
		if (commands.status === "fulfilled") {
			this.post({
				type: "commands",
				commands: (commands.value?.commands ?? []).map((c: any) => ({ name: c.name, description: c.description, source: c.source })),
			});
		}
		if (models.status === "fulfilled") {
			this.post({
				type: "models",
				models: (models.value?.models ?? []).map((m: any) => ({ provider: m.provider, id: m.id, name: m.name })),
			});
		}
		if (levels.status === "fulfilled") this.post({ type: "thinkingLevels", levels: levels.value?.levels ?? [] });
		await this.refreshStats(session);
	}

	private async refreshStats(session: ChatSessionRef): Promise<void> {
		const chat = session.chat;
		if (!chat) return;
		try {
			const [stats, state] = await Promise.all([chat.request("get_session_stats"), chat.request("get_state")]);
			if (this.bound !== session) return;
			this.post({ type: "state", state: publicState(state, session.cwd) });
			this.post({ type: "stats", stats });
		} catch {
			// Pi may be exiting.
		}
	}

	private async receive(raw: unknown): Promise<void> {
		if (!raw || typeof raw !== "object") return;
		const message = raw as Record<string, any>;
		if (message.type === "ready") {
			this.ready = true;
			const queued = this.queue.splice(0);
			for (const item of queued) void this.panel?.webview.postMessage(item);
			await this.sync();
			return;
		}
		const session = this.bound;
		const chat = session?.chat;
		if (!session || !chat) return;
		try {
			switch (message.type) {
				case "send":
					if (typeof message.text !== "string") return;
					await chat.prompt(message.text, Array.isArray(message.images) ? message.images.filter(isImageBlock) : undefined);
					return;
				case "abort": {
					try {
						const queue = await chat.request("clear_queue");
						const restored = [...(queue?.steering ?? []), ...(queue?.followUp ?? [])].join("\n\n");
						if (restored) this.post({ type: "setInput", text: restored });
					} catch {
						// Nothing queued.
					}
					await chat.request("abort");
					return;
				}
				case "setModel":
					if (typeof message.provider !== "string" || typeof message.modelId !== "string") return;
					await chat.request("set_model", { provider: message.provider, modelId: message.modelId });
					await this.refreshMeta(session);
					return;
				case "setThinking":
					if (typeof message.level !== "string") return;
					await chat.request("set_thinking_level", { level: message.level });
					await this.refreshStats(session);
					return;
				case "compact":
					this.post({ type: "notify", level: "info", message: "Compacting…" });
					await chat.request("compact", typeof message.instructions === "string" ? { customInstructions: message.instructions } : {});
					await this.sync();
					return;
				case "refreshStats":
					await this.refreshStats(session);
					return;
				case "uiResponse":
					if (message.response && typeof message.response.id === "string") chat.respondUi(message.response);
					return;
				case "rename":
					await this.host.rename(session.sessionId);
					return;
				case "openInTerminal":
					await this.host.switchView(session.sessionId, "terminal");
					return;
				case "fork":
				case "rewind":
					await this.historyAction(session, message);
					return;
				case "openFile":
					if (typeof message.path !== "string") return;
					await this.openFile(session, message.path, typeof message.line === "number" ? message.line : undefined);
					return;
				case "openLink":
					if (typeof message.href === "string") await this.host.openLink("url", message.href, session.cwd);
					return;
				case "resolveImage":
					if (typeof message.src === "string") await this.resolveImage(session, message.reqId, message.src);
					return;
				case "copy":
					if (typeof message.text === "string") await vscode.env.clipboard.writeText(message.text);
					return;
			}
		} catch (error) {
			if (this.bound === session) this.post({ type: "error", message: errorMessage(error) });
		}
	}

	/** Map the clicked prompt to its session entry, then reuse the session list's fork/rewind. */
	private async historyAction(session: ChatSessionRef, message: Record<string, any>): Promise<void> {
		const action = message.type as "fork" | "rewind";
		if (message.whole === true && action === "fork") {
			await this.host.historyAction("fork", session.sessionId, undefined, { draft: false });
			return;
		}
		if (!session.path) throw new Error("Send a message before using this action.");
		const entries = await listSessionUserMessages(session.path, session.leafId);
		const entry = pickPromptEntry(entries, String(message.text ?? ""), Number(message.indexFromEnd ?? 0));
		if (!entry) throw new Error("Could not find that prompt in the session.");
		await this.host.historyAction(action, session.sessionId, entry.id, { draft: message.draft !== false });
	}

	private resolvePath(session: ChatSessionRef, target: string): string {
		let path = target.trim();
		if (path.startsWith("file://")) path = decodeURIComponent(path.slice("file://".length));
		if (path === "~" || path.startsWith("~/")) return join(homedir(), path.slice(1));
		return isAbsolute(path) ? path : join(session.cwd, path);
	}

	private async openFile(session: ChatSessionRef, target: string, line?: number): Promise<void> {
		const path = this.resolvePath(session, target);
		if (IMAGE_MIME[extname(path).slice(1).toLowerCase()]) {
			// Binary: let VS Code pick its image preview instead of a text editor.
			await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(path));
			return;
		}
		await this.host.openLink("file", line ? `${path}:${line}` : path, session.cwd);
	}

	/** The webview can't read local files; images the model references are read here. */
	private async resolveImage(session: ChatSessionRef, reqId: unknown, src: string): Promise<void> {
		const reply = (fields: object) => {
			if (this.bound === session) this.post({ type: "imageData", reqId, src, ...fields });
		};
		try {
			const path = this.resolvePath(session, src.replace(/[?#].*$/, ""));
			const mime = IMAGE_MIME[extname(path).slice(1).toLowerCase()];
			if (!mime) return reply({ error: "not an image" });
			const stat = await fs.stat(path);
			if (!stat.isFile()) return reply({ error: "not a file" });
			if (stat.size > MAX_IMAGE_BYTES) return reply({ error: `too large (${Math.round(stat.size / 1e6)} MB)`, file: path });
			const data = await fs.readFile(path);
			reply({ dataUrl: `data:${mime};base64,${data.toString("base64")}`, file: path });
		} catch (error) {
			reply({ error: (error as NodeJS.ErrnoException).code === "ENOENT" ? "file not found" : errorMessage(error) });
		}
	}
}

function publicState(state: any, cwd: string): object {
	return {
		model: state?.model ? { provider: state.model.provider, id: state.model.id, name: state.model.name } : undefined,
		thinkingLevel: state?.thinkingLevel,
		isStreaming: state?.isStreaming,
		sessionName: state?.sessionName,
		sessionFile: state?.sessionFile,
		cwd,
	};
}

function isImageBlock(value: unknown): boolean {
	const block = value as Record<string, unknown> | null;
	return Boolean(block && block.type === "image" && typeof block.data === "string" && typeof block.mimeType === "string");
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function chatHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
	const nonce = randomBytes(16).toString("base64");
	const uri = (...parts: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "chat", ...parts));
	const csp = [
		"default-src 'none'",
		`img-src ${webview.cspSource} data: blob: https: http:`,
		`style-src ${webview.cspSource} 'unsafe-inline'`,
		`font-src ${webview.cspSource}`,
		`script-src 'nonce-${nonce}'`,
	].join("; ");
	const script = (path: string) => `<script nonce="${nonce}" src="${uri(...path.split("/"))}"></script>`;
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${uri("vendor", "hljs.css")}">
<link rel="stylesheet" href="${uri("chat.css")}">
<title>Pi Chat</title>
</head>
<body>
<div id="app"></div>
${script("vendor/marked.umd.js")}
${script("vendor/purify.min.js")}
${script("vendor/highlight.min.js")}
${script("chat-render.js")}
${script("chat.js")}
</body>
</html>`;
}
