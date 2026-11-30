// Pure rendering helpers shared by the webview (window.PiRender) and tests.
(function (root) {
	"use strict";

	const PATH_RE = /^(?:~\/|\.{1,2}\/|\/)?(?:[\w.@+-]+\/)+[\w.@+-]+(?::\d+(?:[-:]\d+)?)?$|^[\w@+-][\w.@+-]*\.[A-Za-z][\w]{0,7}(?::\d+(?:[-:]\d+)?)?$/;
	const URL_RE = /^https?:\/\//;
	const IMAGE_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)(?:[?#].*)?$/i;

	/** Whether a link target / path names an image file. */
	function isImagePath(s) {
		return !!s && IMAGE_RE.test(String(s).trim()) && !/^data:/.test(s);
	}

	/** Image blocks from a tool result's content. */
	function toolImages(result) {
		const c = result && result.content;
		return Array.isArray(c) ? c.filter((b) => b && b.type === "image" && b.data) : [];
	}

	function escapeHtml(s) {
		return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
	}

	function looksLikePath(text) {
		if (!text || text.length > 300 || /\s/.test(text) || URL_RE.test(text)) return false;
		if (/^\d+(\.\d+)*$/.test(text)) return false; // version numbers
		return PATH_RE.test(text);
	}

	/** Split "file.ts:12-20" into {path, line}. */
	function parsePathRef(text) {
		const m = /^(.*?)(?::(\d+)(?:[-:]\d+)?)?$/.exec(text);
		return { path: m[1], line: m[2] ? Number(m[2]) : undefined };
	}

	function highlight(code, lang) {
		const hljs = root.hljs;
		if (!hljs) return escapeHtml(code);
		try {
			if (lang && hljs.getLanguage(lang)) return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
			if (code.length < 20000) return hljs.highlightAuto(code).value;
		} catch {}
		return escapeHtml(code);
	}

	function codeBlockHtml(code, lang) {
		const language = (lang || "").trim().split(/\s+/)[0].toLowerCase();
		return (
			`<div class="codeblock"><div class="codeblock-bar"><span class="codeblock-lang">${escapeHtml(language || "text")}</span>` +
			`<button class="icon-btn copy-btn" title="Copy" data-copy>Copy</button></div>` +
			`<pre><code class="hljs${language ? ` language-${escapeHtml(language)}` : ""}">${highlight(code, language)}</code></pre></div>`
		);
	}

	let markedInstance;
	function getMarked() {
		if (markedInstance) return markedInstance;
		const { Marked } = root.marked;
		markedInstance = new Marked({
			gfm: true,
			breaks: false,
			renderer: {
				code({ text, lang }) {
					return codeBlockHtml(text, lang);
				},
				codespan({ text }) {
					// marked >= 13 passes raw text; escaping is the renderer's job.
					if (looksLikePath(text)) return `<code class="path-link" data-path="${escapeHtml(text)}">${escapeHtml(text)}</code>`;
					return `<code>${escapeHtml(text)}</code>`;
				},
				image({ href, title, text }) {
					const alt = escapeHtml(text || "");
					const t = title ? ` title="${escapeHtml(title)}"` : "";
					// Remote/data images load directly; local paths are resolved by the extension host.
					if (/^(https?:|data:image\/)/i.test(href)) return `<img class="md-img" src="${escapeHtml(href)}" alt="${alt}"${t}>`;
					return `<img class="md-img" data-src="${escapeHtml(href)}" alt="${alt}"${t}>`;
				},
				table(token) {
					// Wrap tables so they scroll horizontally instead of squashing.
					const html = root.marked.Renderer.prototype.table.call(this, token);
					return `<div class="table-wrap">${html}</div>`;
				},
			},
		});
		return markedInstance;
	}

	/** Close an unterminated fence so partial streaming output renders sanely. */
	function closeOpenFence(md) {
		const fences = md.match(/^ {0,3}(`{3,}|~{3,})/gm);
		if (fences && fences.length % 2 === 1) return `${md}\n${fences[fences.length - 1].trim()}`;
		return md;
	}

	function renderMarkdown(md, { streaming = false } = {}) {
		let src = String(md ?? "");
		if (streaming) src = closeOpenFence(src);
		let html;
		try {
			html = getMarked().parse(src);
		} catch (e) {
			html = `<pre>${escapeHtml(src)}</pre>`;
		}
		const purify = root.DOMPurify;
		if (purify && purify.sanitize) {
			html = purify.sanitize(html, { ADD_ATTR: ["data-path", "data-copy", "data-src", "target"], FORBID_TAGS: ["style", "form", "input"] });
		}
		return html;
	}

	// ---------------------------------------------------------------- tools

	const str = (v) => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));
	const oneLine = (s, n = 160) => {
		const t = str(s).replace(/\s+/g, " ").trim();
		return t.length > n ? `${t.slice(0, n - 1)}…` : t;
	};

	function shortPath(p, cwd) {
		const s = str(p);
		if (cwd && s.startsWith(cwd + "/")) return s.slice(cwd.length + 1);
		return s.replace(/^\/home\/[^/]+\//, "~/");
	}

	/** Title + one-line summary for a tool call header. */
	function toolSummary(name, args, cwd) {
		const a = args || {};
		switch (name) {
			case "bash":
				return { title: "Ran", detail: oneLine(a.command, 200), mono: true };
			case "read": {
				const range = a.offset ? ` L${a.offset}${a.limit ? `–${Number(a.offset) + Number(a.limit) - 1}` : "+"}` : "";
				return { title: "Read", detail: shortPath(a.path, cwd) + range, path: a.path, mono: true };
			}
			case "edit":
				return { title: "Edited", detail: shortPath(a.path, cwd), path: a.path, mono: true };
			case "write":
				return { title: "Wrote", detail: shortPath(a.path, cwd), path: a.path, mono: true };
			case "task_start":
				return { title: "Started task", detail: oneLine(a.name || a.command), mono: false };
			case "task_logs":
			case "task_status":
			case "task_kill":
			case "task_wait":
			case "task_send":
				return { title: name.replace("task_", "Task "), detail: oneLine(a.taskId || (a.taskIds || []).join(", ")), mono: true };
			case "todo":
				return { title: "Todo", detail: oneLine([a.action, a.subject || (a.id != null ? `#${a.id}` : ""), a.status].filter(Boolean).join(" ")), mono: false };
			case "web_search":
				return { title: "Searched web", detail: oneLine(a.query || (a.queries || []).join(" · ")), mono: false };
			case "fetch_content":
				return { title: "Fetched", detail: oneLine(a.url || (a.urls || []).join(", ")), mono: true };
			case "subagent":
				return { title: "Subagent", detail: oneLine(a.agent ? `${a.agent}: ${a.task || ""}` : a.action || a.workflow || ""), mono: false };
			case "ask_user_question":
				return { title: "Asked", detail: oneLine((a.questions || []).map((q) => q.question).join(" · ")), mono: false };
			case "mcp":
				return { title: "MCP", detail: oneLine(a.tool || a.search || a.server || a.action || ""), mono: true };
			default: {
				const keys = Object.keys(a);
				return { title: name, detail: oneLine(keys.length === 1 ? a[keys[0]] : JSON.stringify(a)), mono: true };
			}
		}
	}

	function resultText(result) {
		if (!result) return "";
		const content = result.content;
		if (typeof content === "string") return content;
		if (!Array.isArray(content)) return "";
		return content
			.map((b) => (b.type === "text" ? b.text : b.type === "image" ? "[image]" : ""))
			.filter(Boolean)
			.join("\n");
	}

	function diffHtml(diff) {
		const lines = String(diff).split("\n");
		return (
			`<pre class="diff">` +
			lines
				.map((l) => {
					const cls = l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : l.trim() === "..." ? "gap" : "ctx";
					return `<span class="dl ${cls}">${escapeHtml(l) || " "}</span>`;
				})
				.join("") +
			`</pre>`
		);
	}

	/** Fallback diff from edit arguments while the result isn't available yet. */
	function editArgsDiff(args) {
		const edits = Array.isArray(args?.edits) ? args.edits : args?.oldText != null ? [{ oldText: args.oldText, newText: args.newText }] : [];
		return edits
			.map((e) =>
				[
					...str(e.oldText)
						.split("\n")
						.map((l) => `-${l}`),
					...str(e.newText)
						.split("\n")
						.map((l) => `+${l}`),
				].join("\n"),
			)
			.join("\n...\n");
	}

	const EXT_LANG = { ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript", py: "python", rs: "rust", go: "go", sh: "bash", bash: "bash", zsh: "bash", md: "markdown", json: "json", jsonl: "json", yaml: "yaml", yml: "yaml", toml: "ini", nix: "nix", css: "css", html: "xml", xml: "xml", sql: "sql", c: "c", h: "c", cc: "cpp", cpp: "cpp", hpp: "cpp", java: "java", rb: "ruby", lua: "lua", txt: "" };
	function langForPath(p) {
		const m = /\.([A-Za-z0-9]+)$/.exec(str(p));
		return m ? (EXT_LANG[m[1].toLowerCase()] ?? m[1].toLowerCase()) : "";
	}

	const MARKDOWNISH = /(^|\n)(#{1,6} |[-*] |\d+\. |\|.*\|)|\*\*[^*]+\*\*/;
	const PLAIN_TOOLS = new Set(["bash", "read", "task_logs", "task_status", "write", "edit"]);

	function truncate(text, max) {
		if (text.length <= max) return { text, cut: 0 };
		return { text: text.slice(0, max), cut: text.length - max };
	}

	/** Body HTML for an expanded tool card. */
	function toolBodyHtml({ name, args, result, isError, details }) {
		const parts = [];
		const a = args || {};
		if (name === "bash" && a.command) parts.push(codeBlockHtml(str(a.command), "bash"));
		else if (name === "edit") parts.push(diffHtml(details?.diff || editArgsDiff(a)));
		else if (name === "write" && a.content != null) {
			const { text, cut } = truncate(str(a.content), 20000);
			parts.push(codeBlockHtml(text, langForPath(a.path)));
			if (cut) parts.push(`<div class="muted small">… ${cut} more characters</div>`);
		} else if (name !== "read" && Object.keys(a).length) {
			parts.push(`<pre class="args">${escapeHtml(JSON.stringify(a, null, 2))}</pre>`);
		}
		const out = resultText(result);
		if (out && !(name === "edit" && !isError) && !(name === "write" && !isError)) {
			const { text, cut } = truncate(out, 30000);
			if (!isError && !PLAIN_TOOLS.has(name) && MARKDOWNISH.test(text)) parts.push(`<div class="tool-md md">${renderMarkdown(text)}</div>`);
			else if (name === "read" && !isError) parts.push(codeBlockHtml(text, langForPath(a.path)));
			else parts.push(`<pre class="output${isError ? " error" : ""}">${escapeHtml(text)}</pre>`);
			if (cut) parts.push(`<div class="muted small">… ${cut} more characters truncated</div>`);
		}
		return parts.join("");
	}

	function formatDuration(ms) {
		if (ms == null) return "";
		if (ms < 1000) return `${ms}ms`;
		const s = ms / 1000;
		if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)}s`;
		return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
	}

	function relativeTime(iso, now = Date.now()) {
		const t = new Date(iso).getTime();
		const d = Math.max(0, now - t) / 1000;
		if (d < 60) return "just now";
		if (d < 3600) return `${Math.floor(d / 60)}m ago`;
		if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
		if (d < 86400 * 7) return `${Math.floor(d / 86400)}d ago`;
		return new Date(iso).toLocaleDateString();
	}

	const api = {
		isImagePath,
		toolImages,
		escapeHtml,
		looksLikePath,
		parsePathRef,
		renderMarkdown,
		closeOpenFence,
		codeBlockHtml,
		toolSummary,
		toolBodyHtml,
		resultText,
		diffHtml,
		editArgsDiff,
		formatDuration,
		relativeTime,
		shortPath,
	};
	root.PiRender = api;
	if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
