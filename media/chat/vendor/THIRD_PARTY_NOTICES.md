# Third-party code in media/chat/vendor

Browser builds copied unmodified (except `hljs.css`, see below) for the chat webview, which
has no build step.

| File | Project | Version | License |
| --- | --- | --- | --- |
| `marked.umd.js` | [marked](https://github.com/markedjs/marked) | 15.0.12 | MIT |
| `purify.min.js` | [DOMPurify](https://github.com/cure53/DOMPurify) | 3.5.0 | Apache-2.0 OR MPL-2.0 |
| `highlight.min.js` | [highlight.js](https://github.com/highlightjs/highlight.js) (`@highlightjs/cdn-assets`) | 11.12.0 | BSD-3-Clause |
| `hljs.css` | highlight.js `github.min.css` + `github-dark.min.css` | 11.12.0 | BSD-3-Clause |

`hljs.css` is the two GitHub themes with every selector scoped to VS Code's
`body.vscode-light` / `body.vscode-dark` (and high-contrast) classes so the code colors follow
the editor theme.
