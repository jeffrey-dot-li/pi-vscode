// Pi chat view: renders one Pi RPC session (transcript, tools, composer). The session
// list switches sessions; the extension rebinds this view and sends a `reset`.
(function () {
	"use strict";
	const vscode = typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : { postMessage: (m) => window.__posted?.push(m) };
	const R = window.PiRender;
	const $ = (sel, el = document) => el.querySelector(sel);
	const h = (tag, attrs = {}, ...children) => {
		const el = document.createElement(tag);
		for (const [k, v] of Object.entries(attrs)) {
			if (v == null || v === false) continue;
			if (k === "class") el.className = v;
			else if (k === "html") el.innerHTML = v;
			else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
			else el.setAttribute(k, v === true ? "" : v);
		}
		for (const c of children.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
		return el;
	};
	const post = (m) => vscode.postMessage(m);

	// ------------------------------------------------------ prompt history
	// Prompts sent from any tab, persisted in the webview state across reloads.
	const HISTORY_MAX = 500;
	const saved = (typeof vscode.getState === "function" && vscode.getState()) || {};
	const sentPrompts = Array.isArray(saved.prompts) ? saved.prompts : []; // [{text, ts}]
	function rememberPrompt(text) {
		const t = String(text || "").trim();
		if (!t) return;
		// Strictly increasing so prompts sent within the same millisecond keep their order.
		const ts = Math.max(Date.now(), (sentPrompts[sentPrompts.length - 1]?.ts ?? 0) + 1);
		if (sentPrompts.length && sentPrompts[sentPrompts.length - 1].text === t) sentPrompts[sentPrompts.length - 1].ts = ts;
		else sentPrompts.push({ text: t, ts });
		if (sentPrompts.length > HISTORY_MAX) sentPrompts.splice(0, sentPrompts.length - HISTORY_MAX);
		if (typeof vscode.setState === "function") vscode.setState({ ...((vscode.getState && vscode.getState()) || {}), prompts: sentPrompts });
	}

	// ------------------------------------------------------------ app shell
	const app = $("#app");
	app.innerHTML = "";
	const titleEl = h("span", { class: "chat-title" }, "Pi");
	const terminalBtn = h("button", { class: "icon-btn text", title: "Restart this session in Pi's terminal UI", onclick: () => post({ type: "openInTerminal" }) }, "Open in Terminal");
	const menuBtn = h("button", { class: "icon-btn", title: "More", onclick: (e) => toggleMenu(e) }, "⋯");
	const topbar = h("header", { class: "topbar" }, titleEl, h("div", { class: "spacer" }), terminalBtn, menuBtn);
	const menu = h("div", { class: "menu hidden" });
	const toast = h("div", { class: "toast hidden" });
	const lightboxImg = h("img", { class: "lightbox-img" });
	const lightboxCap = h("span", { class: "lightbox-cap" });
	const lightboxOpen = h("button", { class: "btn" }, "Open in editor");
	const lightbox = h(
		"div",
		{ class: "lightbox hidden", onclick: (e) => e.target === lightbox && closeLightbox() },
		lightboxImg,
		h("div", { class: "lightbox-bar" }, lightboxCap, h("div", { class: "spacer" }), lightboxOpen, h("button", { class: "btn", onclick: () => closeLightbox() }, "Close")),
	);
	function openLightbox(img) {
		lightboxImg.src = img.currentSrc || img.src;
		const local = img.dataset.src && !/^(https?:|data:)/.test(img.dataset.src) ? img.dataset.src : undefined;
		lightboxCap.textContent = local || img.alt || (img.src.startsWith("data:") ? "image" : img.src);
		lightboxOpen.classList.toggle("hidden", !local);
		lightboxOpen.onclick = () => {
			if (local) post({ type: "openFile", path: local });
			closeLightbox();
		};
		lightbox.classList.remove("hidden");
	}
	function closeLightbox() {
		lightbox.classList.add("hidden");
		lightboxImg.removeAttribute("src");
	}
	let toastTimer;
	function showToast(text, level = "info") {
		toast.className = `toast ${level}`;
		toast.textContent = text;
		clearTimeout(toastTimer);
		toastTimer = setTimeout(() => toast.classList.add("hidden"), level === "error" ? 8000 : 4000);
	}
	let view;
	function renderTitle() {
		if (!view) return;
		const title = view.title();
		titleEl.textContent = title;
		titleEl.title = `${title}${view.state.session.cwd ? `\n${view.state.session.cwd}` : ""}`;
	}

	// -------------------------------------------------------------- one tab
	function createView(id) {
		const tpost = post;
		const state = {
			mode: "idle",
			streaming: false,
			session: {},
			meta: {},
			model: undefined,
			thinkingLevel: undefined,
			models: [],
			levels: [],
			commands: [],
			stats: undefined,
			statuses: {},
			widgets: {},
			queue: { steering: [], followUp: [] },
			images: [],
			dialogs: new Map(),
			slashIndex: 0,
			prompts: [], // [{text, ts}] user prompts in this tab's transcript
		};
		let current; // live assistant message { el, blocks }
		const toolCards = new Map();

		const banner = h("div", { class: "banner hidden" });
		const transcript = h("main", { class: "transcript" });
		const empty = h(
			"div",
			{ class: "empty" },
			h("div", { class: "empty-title" }, "Pi"),
			h("div", { class: "muted" }, "Ask anything. Sessions are shared with the pi CLI — resume them with ", h("code", {}, "pi -r"), ". Switch sessions from the Pi session list."),
		);
		const stickyText = h("span", { class: "sticky-text" });
		const sticky = h("button", { class: "sticky-prompt hidden", title: "Jump to this prompt" }, h("span", { class: "sticky-icon" }, "↑"), stickyText);
		const jumpBtn = h("button", { class: "jump hidden", title: "Scroll to bottom", onclick: () => scrollToBottom(true) }, "↓");
		const widgetsEl = h("div", { class: "widgets hidden" });
		const queueEl = h("div", { class: "queue hidden" });
		const dialogsEl = h("div", { class: "dialogs" });
		const slashMenu = h("div", { class: "slash-menu hidden" });
		const attachments = h("div", { class: "attachments hidden" });
		const input = h("textarea", { class: "input", rows: "1", placeholder: "Message pi…  (/ for commands, Shift+Enter for newline)" });
		const modelSel = h("select", { class: "pill-select", title: "Model" });
		const thinkSel = h("select", { class: "pill-select", title: "Thinking level" });
		const ctxEl = h("span", { class: "ctx muted", title: "Context usage" });
		const sendBtn = h("button", { class: "send", title: "Send (Enter)" }, "↑");
		const composer = h(
			"footer",
			{ class: "composer" },
			dialogsEl,
			h("div", { class: "box" }, slashMenu, attachments, input, h("div", { class: "bar" }, modelSel, thinkSel, h("div", { class: "spacer" }), ctxEl, sendBtn)),
		);
		const statusline = h("div", { class: "statusline muted" });
		const root = h("section", { class: "view" }, banner, h("div", { class: "transcript-wrap" }, transcript, sticky, jumpBtn), widgetsEl, queueEl, composer, statusline);
		root.dataset.tab = id;
		transcript.append(empty);

		// ------------------------------------------------------------ images
		// The webview can't read local files, so local image paths are fetched
		// through the host and cached per tab. Links/paths to images get previews.
		const imageCache = new Map(); // src -> {dataUrl} | {error}
		const imageWaiters = new Map(); // src -> Set<img>
		let imageReq = 0;
		const isRemote = (src) => /^(https?:|data:image\/)/i.test(src);
		function loadImage(img) {
			const src = img.dataset.src;
			img.dataset.state = "loading";
			if (isRemote(src)) {
				img.src = src;
				img.dataset.state = "ok";
				return;
			}
			const hit = imageCache.get(src);
			if (hit) return applyImage(img, hit);
			if (!imageWaiters.has(src)) {
				imageWaiters.set(src, new Set());
				tpost({ type: "resolveImage", src, reqId: ++imageReq });
			}
			imageWaiters.get(src).add(img);
		}
		function applyImage(img, res) {
			if (res.dataUrl) {
				img.src = res.dataUrl;
				img.dataset.state = "ok";
				if (res.file) img.title = res.file;
			} else {
				img.dataset.state = "error";
				const chip = h("span", { class: "img-missing", title: res.file || img.dataset.src }, `🖼 ${img.alt || img.dataset.src} — ${res.error}`);
				img.replaceWith(chip);
			}
		}
		function onImageData(msg) {
			const res = msg.dataUrl ? { dataUrl: msg.dataUrl, file: msg.file } : { error: msg.error || "unavailable", file: msg.file };
			imageCache.set(msg.src, res);
			for (const img of imageWaiters.get(msg.src) || []) if (img.isConnected) applyImage(img, res);
			imageWaiters.delete(msg.src);
			scrollToBottom();
		}
		function previewAfter(anchorEl, src, alt) {
			if (anchorEl.dataset.previewed) return;
			anchorEl.dataset.previewed = "1";
			const block = anchorEl.closest("p, li, td, .md > *") || anchorEl;
			// One preview per image per block.
			for (let n = block.nextElementSibling; n?.classList.contains("img-preview"); n = n.nextElementSibling) if (n.dataset.for === src) return;
			const img = h("img", { class: "md-img", alt: alt || src });
			img.dataset.src = src;
			const wrap = h("div", { class: "img-preview" }, img);
			wrap.dataset.for = src;
			block.after(wrap);
		}
		function hydrateImages(rootEl) {
			for (const a of rootEl.querySelectorAll(".md a[href]:not([data-previewed])")) {
				const href = a.getAttribute("href");
				if (R.isImagePath(href)) previewAfter(a, href, a.textContent);
				else a.dataset.previewed = "0";
			}
			for (const c of rootEl.querySelectorAll(".md code.path-link:not([data-previewed])")) {
				const p = R.parsePathRef(c.dataset.path).path;
				if (R.isImagePath(p)) previewAfter(c, p, p);
				else c.dataset.previewed = "0";
			}
			for (const img of rootEl.querySelectorAll("img.md-img[data-src]:not([data-state])")) loadImage(img);
		}
		let hydrateTimer = 0;
		new MutationObserver(() => {
			if (!hydrateTimer)
				hydrateTimer = setTimeout(() => {
					hydrateTimer = 0;
					hydrateImages(root);
				}, 30);
		}).observe(root, { childList: true, subtree: true });

		const view = {
			id,
			root,
			state,
			unread: false,
			status() {
				if (state.mode === "stopped") return "stopped";
				if (state.mode === "terminal") return "terminal";
				if (state.dialogs.size) return "input";
				if (state.streaming) return "working";
				if (state.mode === "starting") return "starting";
				if (view.unread) return "unread";
				return "idle";
			},
			title() {
				return state.hostTitle || state.session.name || firstUserText() || "New session";
			},
			setMeta(meta) {
				state.meta = meta;
				if (meta.cwd && !state.session.cwd) state.session.cwd = meta.cwd;
				if (!meta.started && state.mode === "idle" && !transcript.querySelector(".msg")) {
					empty.querySelector(".muted").textContent = meta.file ? "Opening session…" : empty.querySelector(".muted").textContent;
				}
			},
			onShow() {
				requestAnimationFrame?.(() => {
					updateSticky();
					input.focus();
				});
			},
			promptRename,
			handle,
			insert(text) {
				const start = input.selectionStart ?? input.value.length;
				input.value = input.value.slice(0, start) + text + input.value.slice(input.selectionEnd ?? start);
				autosize();
				input.focus();
			},
			pickOption(n) {
				const last = [...state.dialogs.values()].pop();
				const btns = last?.querySelectorAll(".option") || [];
				if (n >= 1 && n <= btns.length) {
					btns[n - 1].click();
					return true;
				}
				return false;
			},
			hasDialog: () => state.dialogs.size > 0,
			inputEl: input,
			toolCards,
			sessionCwd: () => state.session.cwd,
		};
		const touchTabs = () => renderTitle();

		// ---------------------------------------------------------- scrolling
		let stick = true;
		transcript.addEventListener("scroll", () => {
			stick = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 60;
			jumpBtn.classList.toggle("hidden", stick);
			updateSticky();
		});
		function scrollToBottom(force) {
			if (force) stick = true;
			if (stick) transcript.scrollTop = transcript.scrollHeight;
			jumpBtn.classList.toggle("hidden", stick);
			updateSticky();
		}

		// ------------------------------------------------------ sticky prompt
		// Shows the prompt of the turn you're reading once it scrolls out of view;
		// clicking it jumps back to that prompt.
		let stickyTarget;
		function updateSticky() {
			if (root.classList.contains("hidden")) return;
			const top = transcript.getBoundingClientRect().top;
			let target;
			for (const el of transcript.querySelectorAll(".msg.user")) {
				const r = el.getBoundingClientRect();
				if (r.top - top < 2) target = r.bottom - top < 8 ? el : undefined;
				else break;
			}
			stickyTarget = target;
			if (!target) {
				sticky.classList.add("hidden");
				return;
			}
			stickyText.textContent = $(".user-text", target)?.textContent.trim().replace(/\s+/g, " ") || "";
			sticky.classList.remove("hidden");
		}
		sticky.addEventListener("click", () => {
			if (!stickyTarget) return;
			stick = false;
			transcript.scrollTo({ top: stickyTarget.offsetTop - 8, behavior: "smooth" });
			stickyTarget.classList.add("flash");
			setTimeout(() => stickyTarget?.classList.remove("flash"), 900);
		});

		// --------------------------------------------------- render throttle
		const dirty = new Set();
		let timer = 0;
		function markDirty(block) {
			dirty.add(block);
			if (!timer) timer = setTimeout(flush, 50);
		}
		function flush() {
			timer = 0;
			for (const b of dirty) b.render(true);
			dirty.clear();
			scrollToBottom();
		}

		// -------------------------------------------------------- transcript
		function clearTranscript() {
			transcript.innerHTML = "";
			toolCards.clear();
			current = undefined;
			transcript.append(empty);
		}
		function append(el) {
			empty.remove();
			transcript.append(el);
			scrollToBottom();
			return el;
		}
		function userText(content) {
			if (typeof content === "string") return content;
			return (content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
		}
		function firstUserText() {
			const u = $(".msg.user .user-text", transcript);
			return u ? u.textContent.trim().slice(0, 80) : "";
		}

		// ------------------------------------------------------------- forking
		const userEls = () => [...transcript.querySelectorAll(".msg.user")];
		function forkAtUser(el, prefill) {
			const users = userEls();
			const i = users.indexOf(el);
			if (i < 0) return;
			post({ type: "fork", text: el._text, indexFromEnd: users.length - 1 - i, draft: prefill });
		}
		function rewindAtUser(el) {
			const users = userEls();
			const i = users.indexOf(el);
			if (i >= 0) post({ type: "rewind", text: el._text, indexFromEnd: users.length - 1 - i });
		}
		/** Branch that keeps everything up to and including `el` (an assistant message). */
		function forkAfter(el) {
			const next = userEls().find((u) => el.compareDocumentPosition(u) & 4 /* FOLLOWING */);
			if (next) forkAtUser(next, false);
			else post({ type: "fork", whole: true });
		}
		view.forkAll = () => post({ type: "fork", whole: true });

		function renderUser(message) {
			const imgs = Array.isArray(message.content) ? message.content.filter((b) => b.type === "image") : [];
			const text = userText(message.content);
			const el = h(
				"div",
				{ class: "msg user" },
				h(
					"div",
					{ class: "bubble" },
					h("div", { class: "user-text md", html: R.renderMarkdown(text) }),
					imgs.length ? h("div", { class: "user-images" }, imgs.map((i) => (i.data ? h("img", { src: `data:${i.mimeType};base64,${i.data}` }) : h("span", { class: "muted" }, "[image]")))) : null,
				),
				h(
					"div",
					{ class: "msg-actions" },
					h("button", { class: "act", title: "Fork: new session with the chat before this prompt, prompt ready to edit", onclick: () => forkAtUser(el, true) }, "⑂ Edit in new branch"),
					h("button", { class: "act", title: "Rewind this session to before this prompt (prompt ready to edit)", onclick: () => rewindAtUser(el) }, "↺ Rewind"),
					h("button", { class: "act", title: "Copy prompt", onclick: () => post({ type: "copy", text }) }, "Copy"),
				),
			);
			el._text = text;
			if (text.trim()) state.prompts.push({ text: text.trim(), ts: message.timestamp || Date.now() });
			append(el);
			touchTabs();
			return el;
		}

		function textBlock() {
			const el = h("div", { class: "md" });
			const b = {
				type: "text",
				el,
				text: "",
				render(streaming) {
					el.innerHTML = R.renderMarkdown(b.text, { streaming });
				},
			};
			return b;
		}

		function thinkingBlock() {
			const body = h("div", { class: "thinking-body md" });
			const label = h("span", {}, "Thinking…");
			const el = h("details", { class: "thinking", open: true }, h("summary", {}, label), body);
			const b = {
				type: "thinking",
				el,
				text: "",
				started: Date.now(),
				render(streaming) {
					body.innerHTML = R.renderMarkdown(b.text, { streaming });
				},
				finish() {
					label.textContent = `Thought for ${R.formatDuration(Date.now() - b.started)}`;
					el.open = false;
				},
			};
			return b;
		}

		function toolCard(callId, name) {
			if (toolCards.has(callId)) return toolCards.get(callId);
			const icon = h("span", { class: "tool-icon spin" });
			const title = h("span", { class: "tool-title" }, name);
			const detail = h("span", { class: "tool-detail" });
			const meta = h("span", { class: "tool-meta muted" });
			const body = h("div", { class: "tool-body" });
			const images = h("div", { class: "tool-images hidden" });
			const head = h("div", { class: "tool-head", role: "button", tabindex: "0" }, icon, title, detail, meta, h("span", { class: "tool-chev" }, "›"));
			const el = h("div", { class: "tool running" }, head, images, body);
			const card = { id: callId, name, args: {}, result: undefined, isError: false, details: undefined, status: "pending", el, expanded: false };
			const toggle = (e) => {
				if (e.target.closest(".path-link")) return;
				card.expanded = !card.expanded;
				el.classList.toggle("open", card.expanded);
				if (card.expanded) renderBody();
			};
			head.addEventListener("click", toggle);
			head.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), toggle(e)));
			function renderBody() {
				body.innerHTML = R.toolBodyHtml(card) || `<div class="muted small">No output</div>`;
			}
			card.update = () => {
				const s = R.toolSummary(card.name, card.args, state.session.cwd);
				title.textContent = s.title;
				detail.textContent = s.detail;
				detail.classList.toggle("mono", !!s.mono);
				if (s.path) {
					detail.classList.add("path-link");
					detail.dataset.path = s.path;
				}
				el.classList.toggle("running", card.status !== "done");
				el.classList.toggle("error", card.isError);
				icon.className = `tool-icon ${card.status === "done" ? (card.isError ? "err" : "ok") : "spin"}`;
				meta.textContent = card.durationMs != null ? R.formatDuration(card.durationMs) : "";
				const imgs = R.toolImages(card.result);
				if (imgs.length !== images.childElementCount) {
					images.innerHTML = "";
					for (const b of imgs) images.append(h("img", { class: "md-img", src: `data:${b.mimeType || "image/png"};base64,${b.data}`, alt: card.args?.path || "tool image" }));
					images.classList.toggle("hidden", !imgs.length);
				}
				if (card.expanded) renderBody();
			};
			card.update();
			toolCards.set(callId, card);
			return card;
		}

		function newAssistant(message) {
			const el = h("div", { class: "msg assistant" });
			append(el);
			current = { el, blocks: new Map(), message };
			return current;
		}

		function renderAssistantInto(target, message) {
			target.el.innerHTML = "";
			target.blocks.clear();
			(message.content || []).forEach((block, i) => {
				if (block.type === "text") {
					if (!block.text?.trim()) return;
					const b = textBlock();
					b.text = block.text;
					b.render(false);
					target.blocks.set(i, b);
					target.el.append(b.el);
				} else if (block.type === "thinking") {
					if (!block.thinking?.trim()) return;
					const b = thinkingBlock();
					b.text = block.thinking;
					b.render(false);
					b.el.open = false;
					b.el.querySelector("summary span").textContent = "Thought";
					target.blocks.set(i, b);
					target.el.append(b.el);
				} else if (block.type === "toolCall") {
					const card = toolCard(block.id, block.name);
					card.args = block.arguments || {};
					card.update();
					target.blocks.set(i, { type: "tool", el: card.el, render() {} });
					target.el.append(card.el);
				}
			});
			if (message.stopReason === "error" || message.stopReason === "aborted") {
				const msg = message.stopReason === "aborted" ? "Stopped." : message.errorMessage || "The model returned an error.";
				target.el.append(h("div", { class: `stop-note ${message.stopReason}` }, msg));
			}
			if (!target.el.childNodes.length) {
				target.el.remove();
				return;
			}
			const text = (message.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n\n").trim();
			if (text && message.stopReason !== "toolUse") {
				const el = target.el;
				el.append(
					h(
						"div",
						{ class: "msg-actions" },
						h("button", { class: "act", title: "Fork: new session that continues from this reply", onclick: () => forkAfter(el) }, "⑂ Branch from here"),
						h("button", { class: "act", title: "Copy reply as Markdown", onclick: () => post({ type: "copy", text }) }, "Copy"),
					),
				);
			}
		}

		function applyToolResult(m) {
			const card = toolCard(m.toolCallId, m.toolName);
			card.result = { content: m.content };
			card.isError = !!m.isError;
			card.details = m.details;
			card.status = "done";
			if (m.durationMs != null) card.durationMs = m.durationMs;
			card.update();
			if (!card.el.isConnected) append(h("div", { class: "msg assistant" }, card.el));
		}

		function renderNote(kind, title, bodyMd) {
			return append(h("details", { class: `note ${kind}` }, h("summary", {}, title), h("div", { class: "md", html: R.renderMarkdown(bodyMd || "") })));
		}

		function renderBash(m) {
			const card = toolCard(`bash-${m.timestamp}-${Math.random()}`, "bash");
			card.args = { command: m.command };
			card.result = { content: [{ type: "text", text: m.output }] };
			card.isError = m.exitCode !== 0 && m.exitCode != null;
			card.status = "done";
			card.update();
			append(h("div", { class: "msg assistant" }, card.el));
		}

		function renderMessage(m) {
			switch (m.role) {
				case "user":
					return renderUser(m);
				case "assistant":
					renderAssistantInto(newAssistant(m), m);
					current = undefined;
					return;
				case "toolResult":
					return applyToolResult(m);
				case "bashExecution":
					return renderBash(m);
				case "custom":
					if (m.display === false) return;
					return renderNote("custom", m.customType || "Message", userText(m.content));
				case "compactionSummary":
					return renderNote("compaction", `Compacted ${Number(m.tokensBefore || 0).toLocaleString()} tokens`, m.summary);
				case "branchSummary":
					return renderNote("branch", "Branch summary", m.summary);
			}
		}

		function renderHistory(messages) {
			clearTranscript();
			for (const m of messages) renderMessage(m);
			scrollToBottom(true);
			touchTabs();
		}

		// ------------------------------------------------------ live events
		function onEvent(e) {
			switch (e.type) {
				case "agent_start":
					setStreaming(true);
					break;
				case "agent_settled":
					setStreaming(false);
					current = undefined;
					post({ type: "refreshStats" });
					break;
				case "message_start": {
					const m = e.message;
					if (m.role === "assistant") newAssistant(m);
					else if (m.role === "user") renderUser(m);
					else if (m.role === "custom" || m.role === "bashExecution") renderMessage(m);
					break;
				}
				case "message_update": {
					if (!current) newAssistant({ role: "assistant", content: [] });
					const u = e.assistantMessageEvent;
					const i = u.contentIndex;
					let b = current.blocks.get(i);
					const addBlock = (factory) => {
						b = factory();
						current.blocks.set(i, b);
						current.el.append(b.el);
					};
					switch (u.type) {
						case "text_start":
							addBlock(textBlock);
							break;
						case "text_delta":
							if (!b) addBlock(textBlock);
							b.text += u.delta;
							markDirty(b);
							break;
						case "text_end":
							if (b) {
								b.text = u.content ?? b.text;
								b.render(false);
							}
							break;
						case "thinking_start":
							addBlock(thinkingBlock);
							break;
						case "thinking_delta":
							if (!b) addBlock(thinkingBlock);
							b.text += u.delta;
							markDirty(b);
							break;
						case "thinking_end":
							if (b) {
								b.text = u.content ?? b.text;
								b.render(false);
								b.finish?.();
							}
							break;
						case "toolcall_start": {
							const card = toolCard(u.id, u.toolName);
							current.blocks.set(i, { type: "tool", el: card.el, render() {} });
							current.el.append(card.el);
							break;
						}
						case "toolcall_end": {
							const tc = u.toolCall;
							const card = toolCard(tc.id, tc.name);
							card.args = tc.arguments || {};
							card.update();
							break;
						}
					}
					scrollToBottom();
					break;
				}
				case "message_end": {
					const m = e.message;
					if (m.role === "assistant") {
						if (!current) newAssistant(m);
						renderAssistantInto(current, m);
						current = undefined;
					} else if (m.role === "toolResult") applyToolResult(m);
					break;
				}
				case "tool_execution_start": {
					const card = toolCard(e.toolCallId, e.toolName);
					card.args = e.args || card.args;
					card.status = "running";
					card.update();
					break;
				}
				case "tool_execution_update": {
					const card = toolCard(e.toolCallId, e.toolName);
					if (e.partialResult) card.result = e.partialResult;
					card.status = "running";
					card.update();
					break;
				}
				case "tool_execution_end": {
					const card = toolCard(e.toolCallId, e.toolName);
					card.result = e.result;
					card.isError = !!e.isError;
					card.durationMs = e.durationMs;
					card.status = "done";
					card.update();
					break;
				}
				case "queue_update":
					state.queue = { steering: e.steering || [], followUp: e.followUp || [] };
					renderQueue();
					break;
				case "compaction_start":
					localToast(`Compacting context (${e.reason})…`);
					break;
				case "compaction_end":
					if (e.result) renderNote("compaction", `Compacted ${Number(e.result.tokensBefore || 0).toLocaleString()} tokens`, e.result.summary);
					else if (e.errorMessage) localToast(`Compaction failed: ${e.errorMessage}`, "error");
					break;
				case "auto_retry_start":
					localToast(`Retrying (${e.attempt}/${e.maxAttempts}): ${e.errorMessage || ""}`);
					break;
				case "auto_retry_end":
					if (!e.success) localToast(`Retry failed: ${e.finalError || ""}`, "error");
					break;
				case "session_info_changed":
					state.session.name = e.name;
					touchTabs();
					break;
				case "thinking_level_changed":
					state.thinkingLevel = e.level;
					renderSelectors();
					break;
				case "extension_error":
					localToast(`Extension error: ${e.error}`, "error");
					break;
			}
		}
		const localToast = (text, level) => showToast(text, level);

		function setStreaming(on) {
			const changed = state.streaming !== on;
			state.streaming = on;
			root.classList.toggle("streaming", on);
			sendBtn.textContent = on ? "■" : "↑";
			sendBtn.title = on ? "Stop (Esc)" : "Send (Enter)";
			input.placeholder = on ? "Steer pi… (Enter queues a message, Esc stops)" : "Message pi…  (/ for commands, Shift+Enter for newline)";
			if (!on) for (const c of toolCards.values()) if (c.status !== "done") ((c.status = "done"), c.update());
			if (changed) touchTabs();
		}

		// ------------------------------------------------------------ chrome
		function renderSelectors() {
			const cur = state.model ? `${state.model.provider}/${state.model.id}` : "";
			const models = state.models.length ? state.models : state.model ? [state.model] : [];
			modelSel.innerHTML = "";
			const byProvider = new Map();
			for (const m of models) {
				if (!byProvider.has(m.provider)) byProvider.set(m.provider, []);
				byProvider.get(m.provider).push(m);
			}
			for (const [prov, list] of byProvider) {
				const g = h("optgroup", { label: prov });
				for (const m of list) g.append(h("option", { value: `${m.provider}/${m.id}`, selected: `${m.provider}/${m.id}` === cur }, m.id));
				modelSel.append(g);
			}
			if (!models.length) modelSel.append(h("option", {}, "model"));
			thinkSel.innerHTML = "";
			const levels = state.levels.length ? state.levels : state.thinkingLevel ? [state.thinkingLevel] : [];
			for (const l of levels) thinkSel.append(h("option", { value: l, selected: l === state.thinkingLevel }, l === "off" ? "no thinking" : l));
			thinkSel.classList.toggle("hidden", levels.length <= 1);
		}
		modelSel.addEventListener("change", () => {
			const v = modelSel.value;
			const i = v.indexOf("/");
			tpost({ type: "setModel", provider: v.slice(0, i), modelId: v.slice(i + 1) });
		});
		thinkSel.addEventListener("change", () => tpost({ type: "setThinking", level: thinkSel.value }));

		function renderStats() {
			const s = state.stats;
			const pct = s?.contextUsage?.percent;
			const parts = [];
			if (pct != null) parts.push(`${Math.round(pct)}% ctx`);
			if (s?.cost) parts.push(`$${s.cost.toFixed(2)}`);
			ctxEl.textContent = parts.join(" · ");
			if (s?.contextUsage) ctxEl.title = `Context ${s.contextUsage.tokens?.toLocaleString() ?? "?"} / ${s.contextUsage.contextWindow?.toLocaleString()} tokens`;
		}

		function renderStatuses() {
			const skip = new Set(["session-info"]);
			const items = Object.entries(state.statuses)
				.filter(([k, v]) => v && !skip.has(k))
				.map(([, v]) => v.trim());
			const cwd = state.session.cwd ? R.shortPath(state.session.cwd) : "";
			statusline.textContent = [cwd, ...items].filter(Boolean).join("  ·  ");
		}

		function renderWidgets() {
			const entries = Object.entries(state.widgets);
			widgetsEl.innerHTML = "";
			widgetsEl.classList.toggle("hidden", !entries.length);
			for (const [, lines] of entries) widgetsEl.append(h("pre", { class: "widget" }, lines.join("\n")));
		}

		function renderQueue() {
			const items = [...state.queue.steering.map((t) => ["steer", t]), ...state.queue.followUp.map((t) => ["follow-up", t])];
			queueEl.innerHTML = "";
			queueEl.classList.toggle("hidden", !items.length);
			for (const [kind, t] of items) queueEl.append(h("div", { class: "queued" }, h("span", { class: "tag" }, kind), h("span", {}, t)));
		}

		function setBanner(kind, text, actions = []) {
			if (!kind) {
				banner.className = "banner hidden";
				banner.innerHTML = "";
				return;
			}
			banner.className = `banner ${kind}`;
			banner.innerHTML = "";
			banner.append(h("span", { class: "banner-text" }, text), ...actions.map(([label, fn]) => h("button", { class: "btn", onclick: fn }, label)));
		}

		function promptRename() {
			tpost({ type: "rename" });
		}

		// ------------------------------------------------------ ext dialogs
		function inlineDialog(req, onDone) {
			const done = (res) => {
				card.remove();
				state.dialogs.delete(req.id);
				touchTabs();
				onDone ? onDone(res) : tpost({ type: "uiResponse", response: { id: req.id, ...res } });
				input.focus();
			};
			const card = h("div", { class: "dialog" });
			if (req.title) card.append(h("div", { class: "dialog-title" }, req.title));
			if (req.message) card.append(h("div", { class: "dialog-msg md", html: R.renderMarkdown(req.message) }));
			const actions = h("div", { class: "dialog-actions" });
			if (req.method === "select") {
				const opts = h("div", { class: "dialog-options" });
				(req.options || []).forEach((o, i) => opts.append(h("button", { class: "btn option", onclick: () => done({ value: o }) }, h("span", { class: "kbd" }, String(i + 1)), o)));
				card.append(opts);
				actions.append(h("button", { class: "btn ghost", onclick: () => done({ cancelled: true }) }, "Dismiss"));
			} else if (req.method === "confirm") {
				actions.append(h("button", { class: "btn primary", onclick: () => done({ confirmed: true }) }, "Yes"), h("button", { class: "btn", onclick: () => done({ confirmed: false }) }, "No"));
			} else {
				const field = req.method === "editor" ? h("textarea", { class: "dialog-input", rows: "6" }) : h("input", { class: "dialog-input", placeholder: req.placeholder || "" });
				if (req.prefill) field.value = req.prefill;
				field.addEventListener("keydown", (e) => {
					if (e.key === "Enter" && (req.method !== "editor" || e.metaKey || e.ctrlKey)) (e.preventDefault(), done({ value: field.value }));
					if (e.key === "Escape") done({ cancelled: true });
				});
				card.append(field);
				actions.append(h("button", { class: "btn primary", onclick: () => done({ value: field.value }) }, "Submit"), h("button", { class: "btn ghost", onclick: () => done({ cancelled: true }) }, "Cancel"));
				setTimeout(() => field.focus(), 0);
			}
			if (req.timeout) {
				const t = h("span", { class: "muted small" });
				const end = Date.now() + req.timeout;
				const tick = () => {
					if (!card.isConnected) return;
					t.textContent = `auto in ${Math.max(0, Math.ceil((end - Date.now()) / 1000))}s`;
					if (Date.now() < end) setTimeout(tick, 500);
					else {
						card.remove();
						state.dialogs.delete(req.id);
						touchTabs();
					}
				};
				tick();
				actions.append(t);
			}
			card.append(actions);
			state.dialogs.set(req.id, card);
			dialogsEl.append(card);
			touchTabs();
		}

		// --------------------------------------------------------- composer
		function autosize() {
			input.style.height = "auto";
			input.style.height = `${Math.min(input.scrollHeight, 320)}px`;
		}
		const LOCAL_COMMANDS = [
			{ name: "name", description: "Rename this session", source: "chat" },
			{ name: "compact", description: "Compact context: /compact [instructions]", source: "chat" },
			{ name: "terminal", description: "Continue this session in a terminal", source: "chat" },
			{ name: "fork", description: "Fork the whole session (hover a prompt to fork from it)", source: "chat" },
		];
		function slashMatches() {
			const m = /^\/(\S*)$/.exec(input.value);
			if (!m) return [];
			const q = m[1].toLowerCase();
			return [...LOCAL_COMMANDS, ...state.commands].filter((c) => c.name.toLowerCase().includes(q)).slice(0, 40);
		}
		function renderSlash() {
			const items = slashMatches();
			slashMenu.classList.toggle("hidden", !items.length);
			slashMenu.innerHTML = "";
			state.slashIndex = Math.min(state.slashIndex, Math.max(0, items.length - 1));
			items.forEach((c, i) =>
				slashMenu.append(
					h("button", { class: `slash-item${i === state.slashIndex ? " active" : ""}`, onmousedown: (e) => (e.preventDefault(), completeSlash(c)) }, h("span", { class: "slash-name" }, `/${c.name}`), h("span", { class: "slash-desc muted" }, c.description || c.source)),
				),
			);
			$(".slash-item.active", slashMenu)?.scrollIntoView?.({ block: "nearest" });
		}
		function completeSlash(c) {
			input.value = `/${c.name} `;
			slashMenu.classList.add("hidden");
			input.focus();
			autosize();
		}
		function handleLocalCommand(text) {
			const m = /^\/(\S+)\s*([\s\S]*)$/.exec(text.trim());
			if (!m) return false;
			const [, cmd, rest] = m;
			switch (cmd) {
				case "name":
					promptRename();
					return true;
				case "compact":
					tpost({ type: "compact", instructions: rest.trim() || undefined });
					return true;
				case "terminal":
					tpost({ type: "openInTerminal" });
					return true;
				case "fork":
					view.forkAll();
					return true;
			}
			return false;
		}
		// Up/Down recall: this tab's prompts plus prompts sent from any tab, newest first.
		const hist = { list: null, index: -1, draft: "" };
		function historyList() {
			const seen = new Set();
			const out = [];
			for (const p of [...state.prompts, ...sentPrompts].sort((a, b) => b.ts - a.ts)) {
				if (seen.has(p.text)) continue;
				seen.add(p.text);
				out.push(p.text);
			}
			return out;
		}
		function recall(dir) {
			if (!hist.list) {
				hist.list = historyList();
				hist.index = -1;
				hist.draft = input.value;
			}
			const next = hist.index + dir;
			if (next < -1 || next >= hist.list.length) return false;
			hist.index = next;
			input.value = next === -1 ? hist.draft : hist.list[next];
			autosize();
			const end = input.value.length;
			input.setSelectionRange(end, end);
			if (next === -1) hist.list = null;
			return true;
		}
		const resetHistory = () => (hist.list = null);
		view.recall = recall;

		function send() {
			const text = input.value;
			resetHistory();
			if (text.trim()) rememberPrompt(text);
			if (!text.trim() && !state.images.length) return;
			if (!state.images.length && handleLocalCommand(text)) {
				input.value = "";
				autosize();
				slashMenu.classList.add("hidden");
				return;
			}
			tpost({ type: "send", text, images: state.images.map(({ data, mimeType }) => ({ type: "image", data, mimeType })) });
			input.value = "";
			state.images = [];
			renderAttachments();
			slashMenu.classList.add("hidden");
			autosize();
			scrollToBottom(true);
		}
		input.addEventListener("input", () => {
			resetHistory();
			autosize();
			state.slashIndex = 0;
			renderSlash();
		});
		input.addEventListener("keydown", (e) => {
			const slashOpen = !slashMenu.classList.contains("hidden");
			if (slashOpen && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
				e.preventDefault();
				const n = slashMatches().length;
				state.slashIndex = (state.slashIndex + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
				renderSlash();
				return;
			}
			if (slashOpen && (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && /^\/\S*$/.test(input.value) && !slashMatches().some((c) => `/${c.name}` === input.value)))) {
				e.preventDefault();
				const c = slashMatches()[state.slashIndex];
				if (c) completeSlash(c);
				return;
			}
			// Up on the first line / Down on the last line walks prompt history
			// (only while browsing history or when no text is selected).
			if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !e.isComposing) {
				const caret = input.selectionStart;
				const noSel = caret === input.selectionEnd;
				const onFirst = !input.value.slice(0, caret).includes("\n");
				const onLast = !input.value.slice(caret).includes("\n");
				const browsing = !!hist.list;
				if (noSel && ((e.key === "ArrowUp" && (onFirst || browsing)) || (e.key === "ArrowDown" && (onLast || browsing) && browsing))) {
					if (recall(e.key === "ArrowUp" ? 1 : -1)) {
						e.preventDefault();
						return;
					}
				}
			}
			if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
				e.preventDefault();
				send();
			} else if (e.key === "Escape") {
				if (slashOpen) slashMenu.classList.add("hidden");
				else if (state.streaming) tpost({ type: "abort" });
			}
		});
		input.addEventListener("paste", (e) => {
			const files = [...(e.clipboardData?.items || [])].filter((i) => i.kind === "file" && i.type.startsWith("image/"));
			if (!files.length) return;
			e.preventDefault();
			for (const item of files) {
				const file = item.getAsFile();
				const reader = new FileReader();
				reader.onload = () => {
					const url = String(reader.result);
					state.images.push({ url, data: url.slice(url.indexOf(",") + 1), mimeType: file.type });
					renderAttachments();
				};
				reader.readAsDataURL(file);
			}
		});
		function renderAttachments() {
			attachments.innerHTML = "";
			attachments.classList.toggle("hidden", !state.images.length);
			state.images.forEach((img, i) =>
				attachments.append(h("div", { class: "thumb" }, h("img", { src: img.url }), h("button", { class: "thumb-x", title: "Remove", onclick: () => (state.images.splice(i, 1), renderAttachments()) }, "✕"))),
			);
		}
		sendBtn.addEventListener("click", () => {
			if (state.streaming && !input.value.trim()) tpost({ type: "abort" });
			else send();
		});

		/** A different session is bound (or the view reloaded): start from a clean slate. */
		function resetSession(msg) {
			clearTranscript();
			for (const card of state.dialogs.values()) card.remove();
			state.dialogs.clear();
			Object.assign(state, {
				mode: msg.mode || "ready",
				session: { cwd: msg.cwd },
				hostTitle: msg.title,
				stats: undefined,
				statuses: {},
				widgets: {},
				queue: { steering: [], followUp: [] },
				images: [],
				prompts: [],
			});
			hist.list = null;
			input.value = "";
			autosize();
			setStreaming(false);
			setBanner(msg.mode === "stopped" ? "error" : null, "Pi exited. Pick the session in the Pi list to start it again.");
			renderAttachments();
			renderQueue();
			renderWidgets();
			renderStatuses();
			renderStats();
			touchTabs();
		}

		// ------------------------------------------------------------- host -> view
		function handle(msg) {
			switch (msg.type) {
				case "reset":
					resetSession(msg);
					break;
				case "meta":
					state.hostTitle = msg.title;
					touchTabs();
					break;
				case "process":
					state.mode = msg.mode;
					if (msg.mode === "stopped") {
						setStreaming(false);
						setBanner("error", "Pi exited. Pick the session in the Pi list to start it again.");
					}
					renderStatuses();
					break;
				case "uiResolved": {
					const card = state.dialogs.get(msg.id);
					if (card) card.remove();
					state.dialogs.delete(msg.id);
					break;
				}
				case "state":
					state.model = msg.state.model;
					state.thinkingLevel = msg.state.thinkingLevel;
					state.session = { ...state.session, file: msg.state.sessionFile, id: msg.state.sessionId, name: msg.state.sessionName, cwd: msg.state.cwd || state.session.cwd };
					if (msg.state.isStreaming != null && msg.state.isStreaming !== state.streaming) setStreaming(msg.state.isStreaming);
					renderSelectors();
					renderStatuses();
					touchTabs();
					break;
				case "history":
					renderHistory(msg.messages);
					break;
				case "event":
					onEvent(msg.event);
					break;
				case "models":
					state.models = msg.models;
					renderSelectors();
					break;
				case "thinkingLevels":
					state.levels = msg.levels;
					renderSelectors();
					break;
				case "commands":
					state.commands = msg.commands;
					break;
				case "stats":
					state.stats = msg.stats;
					renderStats();
					break;
				case "statuses":
					state.statuses = msg.statuses;
					renderStatuses();
					break;
				case "widgets":
					state.widgets = msg.widgets;
					renderWidgets();
					break;
				case "uiRequest":
					inlineDialog(msg.request);
					break;
				case "notify":
					localToast(msg.message, msg.level);
					break;
				case "setInput":
					input.value = msg.text;
					autosize();
					input.focus();
					break;
				case "imageData":
					onImageData(msg);
					break;
				case "insertInput":
					view.insert(msg.text);
					break;
				case "error":
					localToast(msg.message, "error");
					break;
			}
		}

		renderSelectors();
		return view;
	}

	view = createView("chat");
	app.append(topbar, view.root, menu, toast, lightbox);

	// ----------------------------------------------------------- top menu
	function toggleMenu(e) {
		if (!menu.classList.contains("hidden")) return menu.classList.add("hidden");
		const items = [
			["Rename session…", () => post({ type: "rename" })],
			["Fork whole session", () => view.forkAll()],
			["Compact context", () => post({ type: "compact" })],
			["Open in Terminal", () => post({ type: "openInTerminal" })],
		];
		menu.innerHTML = "";
		for (const [label, fn] of items)
			menu.append(
				h(
					"button",
					{
						class: "menu-item",
						onclick: () => {
							menu.classList.add("hidden");
							fn();
						},
					},
					label,
				),
			);
		menu.classList.remove("hidden");
		e.stopPropagation();
	}
	document.addEventListener("click", (e) => {
		if (!menu.contains(e.target)) menu.classList.add("hidden");
	});

	// -------------------------------------------------- global key/clicks
	document.addEventListener("keydown", (e) => {
		// Number keys pick options of the newest select dialog when the input is empty.
		if (view.hasDialog() && !document.activeElement?.closest(".dialog") && !(document.activeElement === view.inputEl && view.inputEl.value)) {
			const n = Number(e.key);
			if (n >= 1 && view.pickOption(n)) e.preventDefault();
		}
	});
	document.addEventListener(
		"keydown",
		(e) => {
			if (e.key === "Escape" && !lightbox.classList.contains("hidden")) {
				e.stopPropagation();
				closeLightbox();
			}
		},
		true,
	);
	document.addEventListener("click", (e) => {
		const img = e.target.closest?.(".view img.md-img, .view .user-images img");
		if (img && img.getAttribute("src")) {
			e.preventDefault();
			openLightbox(img);
			return;
		}
		const copy = e.target.closest("[data-copy]");
		if (copy) {
			const code = copy.closest(".codeblock")?.querySelector("code");
			if (code) {
				post({ type: "copy", text: code.textContent });
				copy.textContent = "Copied";
				setTimeout(() => (copy.textContent = "Copy"), 1200);
			}
			return;
		}
		const p = e.target.closest("[data-path]");
		if (p) {
			e.preventDefault();
			e.stopPropagation();
			const ref = R.parsePathRef(p.dataset.path);
			post({ type: "openFile", path: ref.path, line: ref.line });
			return;
		}
		const a = e.target.closest("a[href]");
		if (a) {
			e.preventDefault();
			const href = a.getAttribute("href");
			if (/^https?:/.test(href)) post({ type: "openLink", href });
			else if (href && !href.startsWith("#")) {
				const ref = R.parsePathRef(href.replace(/^file:\/\//, ""));
				post({ type: "openFile", path: ref.path, line: ref.line });
			}
		}
	});

	// ------------------------------------------------------- host messages
	window.addEventListener("message", (ev) => {
		const msg = ev.data;
		if (!msg || typeof msg.type !== "string") return;
		view.handle(msg);
	});

	renderTitle();
	post({ type: "ready" });
	window.__piChat = { view };
})();
