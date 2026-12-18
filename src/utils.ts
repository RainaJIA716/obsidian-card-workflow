import { MarkdownView, normalizePath, type App, type TFile } from "obsidian";
import { VIEW_TYPE_WORKBENCH, type DatePreset } from "./types";

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "heic"]);

export function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

export function formatDateISO(d: Date): string {
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatDateCompact(dateISO: string): string {
	return dateISO.replace(/-/g, "");
}

export function formatTimeHM(d: Date): string {
	return `${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}

export function formatCreatedStamp(d: Date): string {
	return `${formatDateISO(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function getYearMonth(dateISO: string): string {
	const m = /^(\d{4}-\d{2})/.exec(dateISO);
	return m ? m[1] : formatDateISO(new Date()).slice(0, 7);
}

export function isValidISODate(val: string): boolean {
	return /^\d{4}-\d{2}-\d{2}$/.test(val);
}

export function getYesterdayISO(): string {
	const d = new Date();
	d.setDate(d.getDate() - 1);
	return formatDateISO(d);
}

export function getDateRangeForPreset(
	preset: DatePreset,
	customFrom?: string,
	customTo?: string,
	selectedDay?: string
): { from: string | null; to: string | null } {
	const now = new Date();
	const today = formatDateISO(now);

	switch (preset) {
		case "all":
			return { from: null, to: null };
		case "today":
			return { from: today, to: today };
		case "day":
			return selectedDay ? { from: selectedDay, to: selectedDay } : { from: null, to: null };
		case "week": {
			const day = now.getDay(); // 0=Sun..6=Sat
			const diffToMon = day === 0 ? 6 : day - 1;
			const mon = new Date(now);
			mon.setDate(now.getDate() - diffToMon);
			return { from: formatDateISO(mon), to: today };
		}
		case "month": {
			const first = new Date(now.getFullYear(), now.getMonth(), 1);
			const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
			return { from: formatDateISO(first), to: formatDateISO(last) };
		}
		case "last-month": {
			const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
			const last = new Date(now.getFullYear(), now.getMonth(), 0);
			return { from: formatDateISO(first), to: formatDateISO(last) };
		}
		case "custom":
			return {
				from: customFrom && isValidISODate(customFrom) ? customFrom : null,
				to: customTo && isValidISODate(customTo) ? customTo : null,
			};
	}
}

export interface CalendarCell {
	dateISO: string;
	day: number;
	inCurrentMonth: boolean;
}

export function buildMonthGrid(year: number, month1To12: number): CalendarCell[] {
	const firstDay = new Date(year, month1To12 - 1, 1);
	const startDow = firstDay.getDay(); // 0=Sun..6=Sat
	const offsetMon = startDow === 0 ? 6 : startDow - 1;
	const gridStart = new Date(year, month1To12 - 1, 1 - offsetMon);

	const cells: CalendarCell[] = [];
	for (let i = 0; i < 42; i++) {
		const d = new Date(gridStart);
		d.setDate(gridStart.getDate() + i);
		cells.push({
			dateISO: formatDateISO(d),
			day: d.getDate(),
			inCurrentMonth: d.getMonth() === month1To12 - 1,
		});
	}
	// Trim last week row if entirely in next month
	if (cells.slice(35).every((c) => !c.inCurrentMonth)) {
		return cells.slice(0, 35);
	}
	return cells;
}

export function extractLinkTarget(raw: string): string {
	const trimmed = raw.trim();
	const match = /^\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]$/.exec(trimmed);
	const inner = match ? match[1] : trimmed;
	return inner.replace(/\.md$/i, "").trim();
}

export function toWikilink(target: string): string {
	const clean = extractLinkTarget(target);
	return clean ? `[[${clean}]]` : "";
}

export function normalizeTag(raw: string): string {
	return raw.trim().replace(/^#+/, "").trim();
}

export function normalizeStringArray(val: unknown): string[] {
	if (Array.isArray(val)) {
		return val
			.map((item) => (typeof item === "string" ? item.trim() : String(item ?? "").trim()))
			.filter((s) => s.length > 0);
	}
	if (typeof val === "string" && val.trim().length > 0) {
		return [val.trim()];
	}
	return [];
}

export function sanitizeFileName(raw: string): string {
	return raw
		.replace(/[\\/:*?"<>|#^[\]]+/g, " ")
		.replace(/[\r\n\t]+/g, " ")
		.replace(/\s+/g, " ")
		.replace(/^\.+|\.+$/g, "")
		.trim();
}

export function stripFrontmatter(content: string): string {
	if (!content.startsWith("---")) return content;
	const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(content);
	return match ? content.slice(match[0].length) : content;
}

export function isImageTarget(target: string): boolean {
	const clean = target.split("|")[0].split("#")[0].split("?")[0].trim();
	const dot = clean.lastIndexOf(".");
	if (dot < 0) return false;
	return IMAGE_EXTS.has(clean.slice(dot + 1).toLowerCase());
}

export function extractImageTargets(body: string): string[] {
	const found: string[] = [];
	const seen = new Set<string>();

	// Obsidian embeds ![[image.png]] or ![[image.png|400]]
	const wikiRe = /!\[\[([^\]|#]+)(?:[^\]]*)\]\]/g;
	let m: RegExpExecArray | null;
	while ((m = wikiRe.exec(body)) !== null) {
		const target = m[1].trim();
		if (isImageTarget(target) && !seen.has(target)) {
			seen.add(target);
			found.push(target);
		}
	}

	// Markdown images ![alt](url_or_path)
	const mdRe = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
	while ((m = mdRe.exec(body)) !== null) {
		const target = m[1].trim();
		if (target && !seen.has(target)) {
			seen.add(target);
			found.push(target);
		}
	}

	return found;
}

export function extractBodyUrls(body: string): string[] {
	const found: string[] = [];
	const seen = new Set<string>();
	// Strip markdown image syntax first so image URLs aren't treated as external links
	const withoutImgs = body.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
	const urlRe = /https?:\/\/[^\s<>()\]"']+/gi;
	let m: RegExpExecArray | null;
	while ((m = urlRe.exec(withoutImgs)) !== null) {
		const cleaned = m[0].replace(/[.,;:!?。，；：！？]+$/, "");
		if (cleaned && !seen.has(cleaned)) {
			seen.add(cleaned);
			found.push(cleaned);
		}
	}
	return found;
}

export function cleanBodyToPlainLines(body: string): string[] {
	const lines = body.split(/\r?\n/);
	const out: string[] = [];
	for (const raw of lines) {
		let line = raw
			.replace(/!\[\[[^\]]+\]\]/g, "")
			.replace(/!\[[^\]]*\]\([^)]*\)/g, "")
			.replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
			.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
			.replace(/\[\[([^\]]+)\]\]/g, "$1")
			.replace(/https?:\/\/\S+/g, "")
			.replace(/^#{1,6}\s+/, "")
			.replace(/^[-*+]\s+\[[ xX]\]\s+/, "")
			.replace(/^[-*+>]\s+/, "")
			.replace(/^\d+\.\s+/, "")
			.replace(/[`*_~]/g, "")
			.trim();
		// Drop pure inline-tag lines like "#美食 #商业"
		line = line.replace(/(^|\s)#[^\s#]+/g, "").trim();
		if (line.length > 0) {
			out.push(line);
		}
	}
	return out;
}

export function extractSnippetTitle(body: string, maxChars: number): string {
	const lines = cleanBodyToPlainLines(body);
	if (lines.length === 0) return "";
	const first = lines[0];
	// Split on major sentence delimiters if first sentence is short and clean
	const sentence = first.split(/[。！？!?；;]/)[0].trim() || first;
	const clean = sanitizeFileName(sentence);
	if (!clean) return "";
	if (clean.length <= maxChars) return clean;
	return clean.slice(0, maxChars).trim();
}

export function extractBodyPreview(body: string, maxChars = 240): string {
	const lines = cleanBodyToPlainLines(body);
	if (lines.length === 0) return "";
	const joined = lines.join("\n");
	if (joined.length <= maxChars) return joined;
	return `${joined.slice(0, maxChars).trim()}…`;
}

/**
 * Native Obsidian untitled filenames (e.g. 未命名, 未命名 1, Untitled, Untitled 1)
 * created by mobile widgets or Obsidian's native "+" button.
 */
export function isNativeUntitledBasename(basename: string): boolean {
	return /^(?:未命名|Untitled)(?:\s+\d+)?$/i.test(basename.trim());
}

/**
 * Placeholder filenames created before the user writes anything:
 * e.g. 20261214-1005, 20261214-1005-2, 未命名, Untitled 1
 */
export function isPlaceholderBasename(basename: string): boolean {
	return /^\d{8}-\d{4}(?:-\d+)?$/.test(basename) || isNativeUntitledBasename(basename);
}

/**
 * Fallback filenames when body had no text (pure image/link):
 * e.g. 20261214-1005-美食
 */
export function isTimestampFallbackBasename(basename: string, tags: string[]): boolean {
	if (isPlaceholderBasename(basename)) return true;
	const m = /^\d{8}-\d{4}-(.+?)(?:-\d+)?$/.exec(basename);
	if (!m) return false;
	const suffix = m[1];
	return tags.some((tag) => sanitizeFileName(tag) === suffix);
}

/**
 * Determines whether a record should show an explicit card title or render body directly.
 * Returns null when the basename is auto-generated from the opening text (Scheme B) or a timestamp placeholder.
 */
export function computeDisplayTitle(
	basename: string,
	bodyFirstLine: string,
	tags: string[],
	explicitTitle?: string
): string | null {
	if (explicitTitle && explicitTitle.trim().length > 0) {
		return explicitTitle.trim();
	}
	if (isTimestampFallbackBasename(basename, tags)) {
		return null;
	}
	// Strip leading YYYYMMDD- prefix if present
	const stripped = basename.replace(/^\d{8}-/, "").replace(/-\d+$/, "").trim();
	if (!stripped) return null;

	// If stripped basename matches the start of the cleaned first line of body,
	// it was auto-generated via Scheme B — don't repeat it as a heading!
	if (bodyFirstLine) {
		const normName = sanitizeFileName(stripped).toLowerCase().replace(/\s+/g, "");
		const normLine = sanitizeFileName(bodyFirstLine).toLowerCase().replace(/\s+/g, "");
		if (normName.length >= 2 && normLine.startsWith(normName)) {
			return null;
		}
	}

	return stripped;
}

export function formatLinkLabel(rawUrl: string): string {
	try {
		const normalized = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
		const u = new URL(normalized);
		return u.hostname.replace(/^www\./i, "");
	} catch {
		return rawUrl.slice(0, 28);
	}
}

export function normalizeUrl(raw: string): string | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
	try {
		const u = new URL(withProto);
		if (!u.hostname.includes(".") && u.hostname !== "localhost") return null;
		return withProto;
	} catch {
		return null;
	}
}

export function normalizeFolderPath(folder: string): string {
	const trimmed = folder.trim().replace(/^\/+|\/+$/g, "");
	return trimmed ? normalizePath(trimmed) : "";
}

export function isFileInFolder(filePath: string, folder: string): boolean {
	const norm = normalizeFolderPath(folder);
	if (!norm) return false;
	return filePath === norm || filePath.startsWith(`${norm}/`);
}

export function getMonthFolderPath(recordsFolder: string, dateISO: string): string {
	const root = normalizeFolderPath(recordsFolder) || "Records";
	const ym = getYearMonth(dateISO);
	return normalizePath(`${root}/${ym}`);
}

export function generateId(): string {
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Opens a Markdown file without overwriting a pinned tab or the CARD Workbench tab.
 * If the file is already open in another Markdown tab, reveals that tab instead of duplicating.
 */
export async function openFileSafely(app: App, file: TFile): Promise<void> {
	const mdLeaves = app.workspace.getLeavesOfType("markdown");
	for (const leaf of mdLeaves) {
		if (leaf.view instanceof MarkdownView && leaf.view.file?.path === file.path) {
			await app.workspace.revealLeaf(leaf);
			return;
		}
	}

	const activeLeaf = app.workspace.getLeaf(false);
	const viewType = activeLeaf.view?.getViewType?.();
	const isPinned = Boolean((activeLeaf as unknown as { pinned?: boolean }).pinned);
	const targetLeaf =
		isPinned || viewType === VIEW_TYPE_WORKBENCH
			? app.workspace.getLeaf("tab")
			: activeLeaf;
	await targetLeaf.openFile(file, { active: true });
}
