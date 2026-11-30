import assert from "node:assert/strict";
import test from "node:test";

// The chat webview's render helpers are plain browser JS; load them with the vendored
// Markdown and highlighting libraries the webview uses (DOMPurify needs a DOM, so the
// helpers skip sanitizing here).
const globals = globalThis as Record<string, unknown>;
globals.marked = require("../../media/chat/vendor/marked.umd.js");
globals.hljs = require("../../media/chat/vendor/highlight.min.js");

interface ChatRender {
	renderMarkdown(markdown: string, options?: { streaming?: boolean }): string;
	looksLikePath(text: string): boolean;
	parsePathRef(text: string): { path: string; line?: number };
	isImagePath(text: string): boolean;
	toolImages(result: unknown): Array<{ data: string }>;
	toolSummary(name: string, args: Record<string, unknown>, cwd?: string): { title: string; detail: string };
	toolBodyHtml(card: Record<string, unknown>): string;
	formatDuration(ms: number): string;
}

const render = require("../../media/chat/chat-render.js") as ChatRender;

test("renders every heading level as a real heading (no literal ###)", () => {
	const html = render.renderMarkdown("# One\n\n## Two\n\n### Three\n\n#### Four");
	for (const level of [1, 2, 3, 4]) assert.match(html, new RegExp(`<h${level}[^>]*>`));
	assert.doesNotMatch(html, /###/);
});

test("highlights fenced code, wraps tables, and closes an unterminated fence while streaming", () => {
	const html = render.renderMarkdown("| a | b |\n|---|---|\n| 1 | 2 |\n\n```python\nprint('hi')\n```");
	assert.match(html, /class="table-wrap"><table>/);
	assert.match(html, /hljs language-python/);
	assert.match(render.renderMarkdown("```js\nconst a = 1", { streaming: true }), /class="codeblock"/);
});

test("local images are left for the extension to load; remote ones load directly", () => {
	const html = render.renderMarkdown("![ram](/tmp/ram.png) ![w](https://example.com/w.png)");
	assert.match(html, /<img class="md-img" data-src="\/tmp\/ram.png" alt="ram">/);
	assert.match(html, /<img class="md-img" src="https:\/\/example.com\/w.png" alt="w">/);
	assert.ok(render.isImagePath("out/plot.PNG"));
	assert.ok(!render.isImagePath("notes.md"));
	assert.equal(render.toolImages({ content: [{ type: "text", text: "x" }, { type: "image", data: "AA" }] }).length, 1);
});

test("inline code that names a file becomes an openable path", () => {
	const html = render.renderMarkdown("see `src/app.ts:42`, `npm test`, `1.2.3` and `<b>`");
	assert.match(html, /class="path-link" data-path="src\/app.ts:42"/);
	assert.equal((html.match(/path-link/g) ?? []).length, 1);
	assert.match(html, /<code>&lt;b&gt;<\/code>/);
	assert.deepEqual(render.parsePathRef("src/app.ts:12-20"), { path: "src/app.ts", line: 12 });
	assert.ok(!render.looksLikePath("https://x.com/a/b"));
});

test("summarizes tool calls and renders their bodies", () => {
	assert.deepEqual(render.toolSummary("bash", { command: "ls -la\n/tmp" }).detail, "ls -la /tmp");
	assert.equal(render.toolSummary("read", { path: "/w/src/a.ts", offset: 10, limit: 5 }, "/w").detail, "src/a.ts L10–14");
	const edit = render.toolBodyHtml({ name: "edit", args: { path: "a" }, details: { diff: " 1 x\n-2 a\n+2 b" }, result: { content: [] } });
	assert.match(edit, /dl del/);
	assert.match(edit, /dl add/);
	const bash = render.toolBodyHtml({ name: "bash", args: { command: "echo <hi>" }, result: { content: [{ type: "text", text: "<hi>" }] } });
	assert.match(bash, /pre class="output">&lt;hi&gt;/);
	assert.equal(render.formatDuration(2500), "2.5s");
});
