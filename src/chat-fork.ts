/**
 * The chat view identifies a prompt by its text and its position counted from the
 * newest prompt; fork/rewind need the session entry id. Position is tried first and
 * text breaks ties when the two lists differ (e.g. compaction hid earlier prompts).
 */
export function pickPromptEntry<T extends { id: string; text: string }>(
	entries: readonly T[],
	text: string,
	indexFromEnd: number,
): T | undefined {
	if (!entries.length) return undefined;
	const norm = (value: string) => value.replace(/\s+/g, " ").trim();
	const wanted = norm(text);
	const target = entries.length - 1 - Math.max(0, Math.floor(indexFromEnd));
	const byPosition = entries[target];
	if (byPosition && (!wanted || norm(byPosition.text) === wanted)) return byPosition;
	const matches = entries.map((entry, index) => ({ entry, index })).filter(({ entry }) => norm(entry.text) === wanted);
	matches.sort((a, b) => Math.abs(a.index - target) - Math.abs(b.index - target));
	return matches[0]?.entry;
}
