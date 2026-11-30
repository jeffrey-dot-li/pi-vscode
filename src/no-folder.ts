import { basename, isAbsolute, join, resolve } from "node:path";

/**
 * Folder Pi runs in when the window has no workspace folder, so Pi can be used just to
 * chat with an agent. `configured` is piAgent.noFolderCwd: empty means the home folder,
 * `~/...` and relative paths resolve against home, and a folder that does not exist
 * falls back to home rather than failing every session start.
 */
export function noFolderRoot(
	configured: unknown,
	home: string,
	isDirectory: (path: string) => boolean,
): { name: string; path: string } {
	const raw = typeof configured === "string" ? configured.trim() : "";
	let path = home;
	if (raw) {
		if (raw === "~") path = home;
		else if (raw.startsWith("~/") || raw.startsWith("~\\")) path = join(home, raw.slice(2));
		else path = isAbsolute(raw) ? raw : resolve(home, raw);
		if (!isDirectory(path)) path = home;
	}
	return { name: basename(path) || path, path };
}
