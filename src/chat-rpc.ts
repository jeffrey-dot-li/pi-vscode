import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { StringDecoder } from "node:string_decoder";

/** A record Pi writes on stdout in RPC mode that is not a reply to one of our commands. */
export type PiRpcEvent = { type: string; [key: string]: unknown };

export interface PiRpcOptions {
	file: string;
	args: string[];
	cwd: string;
	env: NodeJS.ProcessEnv;
}

/**
 * Strict JSONL splitter for Pi's RPC stdout. Records end at LF only: U+2028 and
 * U+2029 are valid inside JSON strings, so Node's readline would split records.
 */
export class JsonlDecoder {
	private readonly decoder = new StringDecoder("utf8");
	private buffer = "";

	push(chunk: Buffer | string): string[] {
		this.buffer += typeof chunk === "string" ? chunk : this.decoder.write(chunk);
		const lines: string[] = [];
		let index: number;
		while ((index = this.buffer.indexOf("\n")) >= 0) {
			let line = this.buffer.slice(0, index);
			this.buffer = this.buffer.slice(index + 1);
			if (line.endsWith("\r")) line = line.slice(0, -1);
			if (line) lines.push(line);
		}
		return lines;
	}
}

interface Pending {
	resolve: (data: unknown) => void;
	reject: (error: Error) => void;
	timer?: NodeJS.Timeout;
}

/**
 * Client for `pi --mode rpc`: id-correlated commands over stdin, responses and
 * session events over stdout. Emits `event` (PiRpcEvent), `stderr` (string) and
 * `exit` ({ code, signal, error }).
 */
export class PiRpc extends EventEmitter {
	private child: ChildProcessWithoutNullStreams | undefined;
	private readonly pending = new Map<string, Pending>();
	private nextId = 1;
	private exitedFlag = false;
	stderrTail = "";

	constructor(private readonly options: PiRpcOptions) {
		super();
	}

	get pid(): number {
		return this.child?.pid ?? -1;
	}

	get exited(): boolean {
		return this.exitedFlag;
	}

	start(): void {
		const { file, args, cwd, env } = this.options;
		const child = spawn(file, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
		this.child = child;
		const decoder = new JsonlDecoder();
		child.stdout.on("data", (chunk: Buffer) => {
			for (const line of decoder.push(chunk)) this.handleLine(line);
		});
		child.stderr.on("data", (chunk: Buffer) => {
			const text = chunk.toString();
			this.stderrTail = (this.stderrTail + text).slice(-4000);
			this.emit("stderr", text);
		});
		child.stdin.on("error", () => undefined);
		child.on("error", (error) => this.finish(null, null, error));
		child.on("exit", (code, signal) => this.finish(code, signal));
	}

	private handleLine(line: string): void {
		let record: PiRpcEvent;
		try {
			record = JSON.parse(line) as PiRpcEvent;
		} catch {
			this.emit("stderr", `unparseable RPC line: ${line.slice(0, 200)}\n`);
			return;
		}
		const id = typeof record.id === "string" ? record.id : undefined;
		if (record.type === "response" && id && this.pending.has(id)) {
			const pending = this.pending.get(id)!;
			this.pending.delete(id);
			if (pending.timer) clearTimeout(pending.timer);
			if (record.success) pending.resolve(record.data);
			else pending.reject(new Error(typeof record.error === "string" ? record.error : `${String(record.command)} failed`));
			return;
		}
		this.emit("event", record);
	}

	private finish(code: number | null, signal: NodeJS.Signals | null, error?: Error): void {
		if (this.exitedFlag) return;
		this.exitedFlag = true;
		for (const pending of this.pending.values()) {
			if (pending.timer) clearTimeout(pending.timer);
			pending.reject(new Error("pi exited"));
		}
		this.pending.clear();
		this.emit("exit", { code, signal, error });
	}

	/** Write one record; false once Pi has exited. */
	send(record: object): boolean {
		if (this.exitedFlag || !this.child) return false;
		this.child.stdin.write(`${JSON.stringify(record)}\n`);
		return true;
	}

	/** Send a command and resolve with its response data. */
	request<T = any>(type: string, fields: object = {}, timeoutMs = 0): Promise<T> {
		const id = `c${this.nextId++}`;
		return new Promise<T>((resolve, reject) => {
			const pending: Pending = { resolve: resolve as (data: unknown) => void, reject };
			if (timeoutMs > 0) {
				pending.timer = setTimeout(() => {
					this.pending.delete(id);
					reject(new Error(`${type} timed out`));
				}, timeoutMs);
			}
			this.pending.set(id, pending);
			if (!this.send({ ...fields, id, type })) {
				this.pending.delete(id);
				if (pending.timer) clearTimeout(pending.timer);
				reject(new Error("pi is not running"));
			}
		});
	}

	kill(signal: NodeJS.Signals = "SIGTERM"): void {
		if (this.exitedFlag || !this.child) return;
		try {
			// Closing stdin asks Pi for an orderly shutdown; the signal covers a stuck run.
			this.child.stdin.end();
		} catch {
			// Already closed.
		}
		const child = this.child;
		const timer = setTimeout(() => {
			if (!this.exitedFlag) child.kill(signal);
		}, 2_000);
		timer.unref?.();
	}
}
