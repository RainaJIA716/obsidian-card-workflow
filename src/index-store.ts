import { TFile, type App, type CachedMetadata } from "obsidian";
import type {
	CardSettings,
	DocRelations,
	PersonStat,
	RecordEntry,
	RelatedDocItem,
	TopicStat,
} from "./types";
import {
	cleanBodyToPlainLines,
	computeDisplayTitle,
	extractBodyPreview,
	extractBodyUrls,
	extractImageTargets,
	extractLinkTarget,
	formatDateISO,
	isFileInFolder,
	isImageTarget,
	isValidISODate,
	normalizeStringArray,
	normalizeTag,
} from "./utils";

interface BodyCacheEntry {
	mtime: number;
	preview: string;
	firstLine: string;
	images: string[];
	bodyUrls: string[];
}

export class CardIndexStore {
	private app: App;
	private getSettings: () => CardSettings;
	private entriesByPath = new Map<string, RecordEntry>();
	private bodyCache = new Map<string, BodyCacheEntry>();
	private listeners = new Set<() => void>();
	private pendingBodyReads = new Set<string>();
	private notifyTimer: number | null = null;

	constructor(app: App, getSettings: () => CardSettings) {
		this.app = app;
		this.getSettings = getSettings;
	}

	onChange(cb: () => void): () => void {
		this.listeners.add(cb);
		return () => {
			this.listeners.delete(cb);
		};
	}

	private scheduleNotify(): void {
		if (this.notifyTimer !== null) return;
		this.notifyTimer = window.setTimeout(() => {
			this.notifyTimer = null;
			for (const cb of this.listeners) {
				cb();
			}
		}, 60);
	}

	dispose(): void {
		if (this.notifyTimer !== null) {
			window.clearTimeout(this.notifyTimer);
			this.notifyTimer = null;
		}
		this.listeners.clear();
	}

	rebuild(): void {
		this.entriesByPath.clear();
		const files = this.app.vault.getMarkdownFiles();
		for (const file of files) {
			this.indexFile(file, false);
		}
		this.scheduleNotify();
	}

	refreshFile(file: TFile): void {
		this.indexFile(file, true);
	}

	patchEntry(
		path: string,
		patch: Partial<Pick<RecordEntry, "source" | "date" | "tags" | "people">>
	): void {
		const existing = this.entriesByPath.get(path);
		if (!existing) return;
		if (patch.source !== undefined) existing.source = patch.source;
		if (patch.date !== undefined) existing.date = patch.date;
		if (patch.tags !== undefined) existing.tags = [...patch.tags];
		if (patch.people !== undefined) existing.people = [...patch.people];
		this.scheduleNotify();
	}

	removePath(path: string): void {
		const had = this.entriesByPath.delete(path);
		this.bodyCache.delete(path);
		if (had) this.scheduleNotify();
	}

	handleRename(file: TFile, oldPath: string): void {
		const oldBody = this.bodyCache.get(oldPath);
		this.entriesByPath.delete(oldPath);
		this.bodyCache.delete(oldPath);
		if (oldBody) {
			this.bodyCache.set(file.path, oldBody);
		}
		this.indexFile(file, true);
	}

	private indexFile(file: TFile, notify: boolean): void {
		const settings = this.getSettings();
		const cache = this.app.metadataCache.getFileCache(file);
		const entry = this.buildEntry(file, cache, settings);
		this.entriesByPath.set(file.path, entry);

		// Async read body if uncached or mtime changed (only for records or recently touched notes)
		const cachedBody = this.bodyCache.get(file.path);
		if (!cachedBody || cachedBody.mtime !== file.stat.mtime) {
			this.enqueueBodyRead(file);
		}

		if (notify) this.scheduleNotify();
	}

	private enqueueBodyRead(file: TFile): void {
		if (this.pendingBodyReads.has(file.path)) return;
		this.pendingBodyReads.add(file.path);
		void this.app.vault.cachedRead(file).then(
			(content) => {
				this.pendingBodyReads.delete(file.path);
				const withoutFm = this.stripFm(content);
				const lines = cleanBodyToPlainLines(withoutFm);
				const bodyData: BodyCacheEntry = {
					mtime: file.stat.mtime,
					preview: extractBodyPreview(withoutFm, 260),
					firstLine: lines[0] ?? "",
					images: extractImageTargets(withoutFm),
					bodyUrls: extractBodyUrls(withoutFm),
				};
				this.bodyCache.set(file.path, bodyData);

				const existing = this.entriesByPath.get(file.path);
				if (existing) {
					existing.bodyPreview = bodyData.preview;
					existing.bodyFirstLine = bodyData.firstLine;
					existing.images = bodyData.images;
					const cache = this.app.metadataCache.getFileCache(file);
					const fm = cache?.frontmatter;
					const fmLinks = normalizeStringArray(fm?.links);
					existing.links = Array.from(new Set([...fmLinks, ...bodyData.bodyUrls]));
					const explicitTitle = typeof fm?.title === "string" ? fm.title : undefined;
					existing.displayTitle = computeDisplayTitle(
						file.basename,
						bodyData.firstLine,
						existing.tags,
						explicitTitle
					);
					existing.hasCustomTitle = existing.displayTitle !== null;
					this.scheduleNotify();
				}
			},
			() => {
				this.pendingBodyReads.delete(file.path);
			}
		);
	}

	private stripFm(content: string): string {
		if (!content.startsWith("---")) return content;
		const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(content);
		return match ? content.slice(match[0].length) : content;
	}

	private buildEntry(
		file: TFile,
		cache: CachedMetadata | null,
		settings: CardSettings
	): RecordEntry {
		const fm = (cache?.frontmatter ?? {}) as Record<string, unknown>;
		const inRecordsFolder = isFileInFolder(file.path, settings.recordsFolder);
		const isRecord = fm.type === "record" || (inRecordsFolder && fm.type !== "person");

		// Date resolution: frontmatter.date -> YYYYMMDD prefix -> ctime
		let date = "";
		if (typeof fm.date === "string" && isValidISODate(fm.date.trim())) {
			date = fm.date.trim();
		} else if (fm.date instanceof Date) {
			date = formatDateISO(fm.date);
		} else {
			const m = /^(\d{4})(\d{2})(\d{2})/.exec(file.basename);
			if (m) {
				date = `${m[1]}-${m[2]}-${m[3]}`;
			} else {
				date = formatDateISO(new Date(file.stat.ctime));
			}
		}

		const created =
			typeof fm.created === "string" && fm.created.trim()
				? fm.created.trim()
				: `${date} 00:00`;

		const source =
			typeof fm.source === "string" && fm.source.trim()
				? fm.source.trim()
				: "";

		// Merge frontmatter tags + inline body #tags
		const tagSet = new Set<string>();
		for (const raw of normalizeStringArray(fm.tags)) {
			const clean = normalizeTag(raw);
			if (clean) tagSet.add(clean);
		}
		if (cache?.tags) {
			for (const t of cache.tags) {
				const clean = normalizeTag(t.tag);
				if (clean) tagSet.add(clean);
			}
		}
		const tags = Array.from(tagSet);

		// Links (external URLs)
		const links = normalizeStringArray(fm.links);

		// People (normalized names without [[ ]])
		const peopleSet = new Set<string>();
		for (const raw of normalizeStringArray(fm.people)) {
			const name = extractLinkTarget(raw);
			if (name) peopleSet.add(name);
		}
		const people = Array.from(peopleSet);

		// Related docs from frontmatter
		const relatedSet = new Set<string>();
		for (const raw of normalizeStringArray(fm.related)) {
			const target = extractLinkTarget(raw);
			if (target) relatedSet.add(target);
		}
		const related = Array.from(relatedSet);

		// Inline wikilinks from body (excluding image embeds)
		const inlineSet = new Set<string>();
		if (cache?.links) {
			for (const link of cache.links) {
				const target = extractLinkTarget(link.link);
				if (target && !isImageTarget(target)) {
					inlineSet.add(target);
				}
			}
		}
		const inlineLinks = Array.from(inlineSet);

		const bodyData = this.bodyCache.get(file.path);
		const preview = bodyData?.preview ?? "";
		const firstLine = bodyData?.firstLine ?? "";
		const images = bodyData?.images ?? [];
		const mergedLinks = Array.from(new Set([...links, ...(bodyData?.bodyUrls ?? [])]));
		const explicitTitle = typeof fm.title === "string" ? fm.title : undefined;
		const displayTitle = computeDisplayTitle(file.basename, firstLine, tags, explicitTitle);

		return {
			file,
			path: file.path,
			basename: file.basename,
			isRecord,
			source,
			date,
			created,
			tags,
			links: mergedLinks,
			people,
			related,
			inlineLinks,
			bodyPreview: preview,
			bodyFirstLine: firstLine,
			images,
			displayTitle,
			hasCustomTitle: displayTitle !== null,
			mtime: file.stat.mtime,
		};
	}

	getEntry(path: string): RecordEntry | null {
		return this.entriesByPath.get(path) ?? null;
	}

	getAllEntries(): RecordEntry[] {
		return Array.from(this.entriesByPath.values());
	}

	getRecords(): RecordEntry[] {
		return Array.from(this.entriesByPath.values())
			.filter((e) => e.isRecord)
			.sort((a, b) => {
				if (a.date !== b.date) return b.date.localeCompare(a.date);
				if (a.created !== b.created) return b.created.localeCompare(a.created);
				return b.mtime - a.mtime;
			});
	}

	getDateCounts(records?: RecordEntry[]): Map<string, number> {
		const map = new Map<string, number>();
		const list = records ?? this.getRecords();
		for (const rec of list) {
			map.set(rec.date, (map.get(rec.date) ?? 0) + 1);
		}
		return map;
	}

	getTopics(): TopicStat[] {
		const map = new Map<string, TopicStat>();
		for (const rec of this.getRecords()) {
			for (const tag of rec.tags) {
				let stat = map.get(tag);
				if (!stat) {
					stat = { tag, count: 0, latestDate: rec.date, sourceCounts: {} };
					map.set(tag, stat);
				}
				stat.count += 1;
				if (rec.date > stat.latestDate) stat.latestDate = rec.date;
				if (rec.source) {
					stat.sourceCounts[rec.source] = (stat.sourceCounts[rec.source] ?? 0) + 1;
				}
			}
		}
		return Array.from(map.values()).sort((a, b) => {
			if (b.count !== a.count) return b.count - a.count;
			return b.latestDate.localeCompare(a.latestDate);
		});
	}

	getAllKnownTags(): string[] {
		const settings = this.getSettings();
		const counts = new Map<string, number>();
		for (const preset of settings.presetTags) {
			const clean = normalizeTag(preset);
			if (clean) counts.set(clean, 0);
		}
		for (const rec of this.getRecords()) {
			for (const tag of rec.tags) {
				counts.set(tag, (counts.get(tag) ?? 0) + 1);
			}
		}
		return Array.from(counts.entries())
			.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
			.map(([tag]) => tag);
	}

	resolvePersonFile(personName: string): TFile | null {
		const settings = this.getSettings();
		const directPath = settings.peopleFolder
			? `${settings.peopleFolder.replace(/\/+$/, "")}/${personName}.md`
			: `${personName}.md`;
		const direct = this.app.vault.getAbstractFileByPath(directPath);
		if (direct instanceof TFile) return direct;

		const resolved = this.app.metadataCache.getFirstLinkpathDest(personName, "");
		if (resolved instanceof TFile) {
			const cache = this.app.metadataCache.getFileCache(resolved);
			const fm = cache?.frontmatter;
			if (fm?.type === "person" || isFileInFolder(resolved.path, settings.peopleFolder)) {
				return resolved;
			}
		}
		return null;
	}

	getPeople(): PersonStat[] {
		const settings = this.getSettings();
		const map = new Map<string, PersonStat>();

		const ensurePerson = (name: string): PersonStat => {
			let stat = map.get(name);
			if (!stat) {
				stat = {
					name,
					count: 0,
					latestDate: "",
					file: this.resolvePersonFile(name),
					records: [],
				};
				map.set(name, stat);
			}
			return stat;
		};

		// 1. Collect from all records' people field (and body links to known person notes)
		const personFilesByPath = new Map<string, string>();
		for (const entry of this.entriesByPath.values()) {
			const cache = this.app.metadataCache.getFileCache(entry.file);
			const fm = cache?.frontmatter;
			if (fm?.type === "person" || isFileInFolder(entry.path, settings.peopleFolder)) {
				personFilesByPath.set(entry.path, entry.basename);
				ensurePerson(entry.basename);
			}
		}

		for (const entry of this.getRecords()) {
			const linkedPeople = new Set<string>(entry.people);

			// Also check if body wikilinks point to an existing person file
			for (const inlineTarget of entry.inlineLinks) {
				const dest = this.app.metadataCache.getFirstLinkpathDest(inlineTarget, entry.path);
				if (dest && personFilesByPath.has(dest.path)) {
					const pName = personFilesByPath.get(dest.path);
					if (pName) linkedPeople.add(pName);
				}
			}

			for (const pName of linkedPeople) {
				const stat = ensurePerson(pName);
				stat.records.push(entry);
				stat.count += 1;
				if (!stat.latestDate || entry.date > stat.latestDate) {
					stat.latestDate = entry.date;
				}
			}
		}

		return Array.from(map.values()).sort((a, b) => {
			if (b.count !== a.count) return b.count - a.count;
			if (b.latestDate !== a.latestDate) return b.latestDate.localeCompare(a.latestDate);
			return a.name.localeCompare(b.name);
		});
	}

	getAllKnownPeopleNames(): string[] {
		return this.getPeople().map((p) => p.name);
	}

	getDocRelations(filePath: string): DocRelations {
		const entry = this.entriesByPath.get(filePath) ?? null;
		const file = entry?.file ?? null;
		const targetName = entry?.displayTitle ?? entry?.basename ?? filePath;

		const outgoing: RelatedDocItem[] = [];
		const outgoingSeen = new Set<string>();

		const addOutgoing = (target: string, reason: "frontmatter" | "body") => {
			if (!target) return;
			const resolved = this.app.metadataCache.getFirstLinkpathDest(target, filePath);
			if (resolved && resolved.path === filePath) return;
			if (resolved && isImageTarget(resolved.path)) return;
			const key = resolved ? resolved.path : `unresolved:${target.toLowerCase()}`;
			if (outgoingSeen.has(key)) return;
			outgoingSeen.add(key);

			const targetEntry = resolved ? this.entriesByPath.get(resolved.path) ?? null : null;
			outgoing.push({
				target: targetEntry?.displayTitle ?? resolved?.basename ?? target,
				file: resolved,
				entry: targetEntry,
				reason,
			});
		};

		if (entry) {
			for (const rel of entry.related) {
				addOutgoing(rel, "frontmatter");
			}
			for (const inline of entry.inlineLinks) {
				// Skip if it's already listed as a person
				if (entry.people.includes(inline)) continue;
				addOutgoing(inline, "body");
			}
		}

		// Incoming links (backlinks across entire vault!)
		const incoming: RelatedDocItem[] = [];
		const incomingSeen = new Set<string>();

		if (file) {
			// 1. Check Obsidian's resolvedLinks map (covers body links & frontmatter links)
			const resolvedLinks = this.app.metadataCache.resolvedLinks;
			for (const [sourcePath, targets] of Object.entries(resolvedLinks)) {
				if (sourcePath === filePath) continue;
				if (targets && Object.prototype.hasOwnProperty.call(targets, filePath)) {
					if (incomingSeen.has(sourcePath)) continue;
					incomingSeen.add(sourcePath);
					const srcEntry = this.entriesByPath.get(sourcePath) ?? null;
					const srcFile = srcEntry?.file ?? this.app.vault.getAbstractFileByPath(sourcePath);
					incoming.push({
						target: srcEntry?.displayTitle ?? (srcFile instanceof TFile ? srcFile.basename : sourcePath),
						file: srcFile instanceof TFile ? srcFile : null,
						entry: srcEntry,
						reason: "backlink",
					});
				}
			}

			// 2. Also scan our indexed entries' frontmatter `related` in case metadataCache hasn't resolved a newly written link
			for (const other of this.entriesByPath.values()) {
				if (other.path === filePath || incomingSeen.has(other.path)) continue;
				const matchesRelated = other.related.some((rel) => {
					if (rel === file.basename || rel === file.path.replace(/\.md$/i, "")) return true;
					const dest = this.app.metadataCache.getFirstLinkpathDest(rel, other.path);
					return dest?.path === filePath;
				});
				if (matchesRelated) {
					incomingSeen.add(other.path);
					incoming.push({
						target: other.displayTitle ?? other.basename,
						file: other.file,
						entry: other,
						reason: "backlink",
					});
				}
			}
		}

		// Related via shared people
		const bySharedPerson: RelatedDocItem[] = [];
		if (entry && entry.people.length > 0) {
			const myPeople = new Set(entry.people);
			for (const other of this.getRecords()) {
				if (other.path === filePath) continue;
				if (outgoingSeen.has(other.path) || incomingSeen.has(other.path)) continue;
				const shared = other.people.filter((p) => myPeople.has(p));
				if (shared.length > 0) {
					bySharedPerson.push({
						target: other.displayTitle ?? other.basename,
						file: other.file,
						entry: other,
						reason: "shared-person",
						sharedPeople: shared,
					});
				}
			}
		}

		// Sort incoming & shared by date desc
		const sortByRecency = (a: RelatedDocItem, b: RelatedDocItem) => {
			const da = a.entry?.date ?? "";
			const db = b.entry?.date ?? "";
			return db.localeCompare(da);
		};
		incoming.sort(sortByRecency);
		bySharedPerson.sort(sortByRecency);

		return {
			targetPath: filePath,
			targetName,
			entry,
			file,
			outgoing,
			incoming,
			bySharedPerson,
		};
	}

	searchLinkableDocs(query: string, excludePath?: string, limit = 20): RecordEntry[] {
		const q = query.trim().toLowerCase();
		const all = this.getAllEntries().filter((e) => e.path !== excludePath);

		if (!q) {
			return all
				.sort((a, b) => {
					if (a.isRecord !== b.isRecord) return a.isRecord ? -1 : 1;
					return b.mtime - a.mtime;
				})
				.slice(0, limit);
		}

		const scored: Array<{ entry: RecordEntry; score: number }> = [];
		for (const e of all) {
			let score = 0;
			const titleLower = (e.displayTitle ?? "").toLowerCase();
			const baseLower = e.basename.toLowerCase();
			const bodyLower = e.bodyPreview.toLowerCase();
			const tagHit = e.tags.some((t) => t.toLowerCase().includes(q));
			const personHit = e.people.some((p) => p.toLowerCase().includes(q));

			if (titleLower.includes(q)) score += 10;
			if (baseLower.includes(q)) score += 8;
			if (tagHit) score += 5;
			if (personHit) score += 4;
			if (bodyLower.includes(q)) score += 3;

			if (score > 0) {
				scored.push({ entry: e, score });
			}
		}

		return scored
			.sort((a, b) => b.score - a.score || b.entry.mtime - a.entry.mtime)
			.slice(0, limit)
			.map((s) => s.entry);
	}
}
