import { MarkdownView, Notice, TFile, normalizePath, type App } from "obsidian";
import { t } from "./i18n";
import type { CardSettings, ProjectStatus, RecordEntry, TodoStatus } from "./types";
import {
	extractSnippetTitle,
	formatCreatedStamp,
	formatDateCompact,
	formatDateISO,
	formatTimeHM,
	getMonthFolderPath,
	isFileInFolder,
	isNativeUntitledBasename,
	isPlaceholderBasename,
	isValidISODate,
	normalizeFolderPath,
	normalizeStringArray,
	normalizeTag,
	openFileSafely,
	sanitizeFileName,
	stripFrontmatter,
} from "./utils";

export interface NewRecordOptions {
	date?: string;
	source?: string;
	tags?: string[];
	people?: string[];
	todoStatus?: TodoStatus;
	projectStatus?: ProjectStatus;
	highlight?: boolean;
	startDate?: string;
	dueDate?: string;
	doneDate?: string;
	project?: string;
}

export class RecordManager {
	private app: App;
	private getSettings: () => CardSettings;
	/** Paths of notes created in this session that are still eligible for Scheme B auto-naming / empty-draft cleanup */
	private freshDraftPaths = new Set<string>();
	/** Paths of native untitled notes (e.g. from mobile widget / native "+") created in this session */
	private nativeUntitledPaths = new Set<string>();
	/** Paths that have already been auto-renamed once (never auto-rename again) */
	private settledPaths = new Set<string>();
	/** Paths currently being renamed internally by plugin (date move / auto-rename) */
	private internalRenameTargets = new Set<string>();
	private renameTimers = new Map<string, number>();

	constructor(app: App, getSettings: () => CardSettings) {
		this.app = app;
		this.getSettings = getSettings;
	}

	dispose(): void {
		for (const id of this.renameTimers.values()) {
			window.clearTimeout(id);
		}
		this.renameTimers.clear();
		this.freshDraftPaths.clear();
		this.nativeUntitledPaths.clear();
	}

	trackNativeUntitledIfApplicable(file: TFile): void {
		if (!isNativeUntitledBasename(file.basename)) return;
		const settings = this.getSettings();
		const inRecords = isFileInFolder(file.path, settings.recordsFolder);
		const inRoot = !file.parent || file.parent.path === "" || file.parent.path === "/";
		if (inRecords || inRoot) {
			this.nativeUntitledPaths.add(file.path);
		}
	}

	async ensureFolder(folderPath: string): Promise<void> {
		const norm = normalizeFolderPath(folderPath);
		if (!norm) return;
		const existing = this.app.vault.getAbstractFileByPath(norm);
		if (existing) return;

		const parts = norm.split("/");
		let current = "";
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			if (!this.app.vault.getAbstractFileByPath(current)) {
				await this.app.vault.createFolder(current);
			}
		}
	}

	private getUniqueFilePath(folderPath: string, desiredBase: string, currentPath?: string): string {
		const normFolder = normalizeFolderPath(folderPath);
		const prefix = normFolder ? `${normFolder}/` : "";
		const cleanBase = sanitizeFileName(desiredBase) || formatDateCompact(formatDateISO(new Date()));

		let candidate = normalizePath(`${prefix}${cleanBase}.md`);
		if (candidate === currentPath || !this.app.vault.getAbstractFileByPath(candidate)) {
			return candidate;
		}
		for (let i = 2; i < 999; i++) {
			candidate = normalizePath(`${prefix}${cleanBase}-${i}.md`);
			if (candidate === currentPath || !this.app.vault.getAbstractFileByPath(candidate)) {
				return candidate;
			}
		}
		return normalizePath(`${prefix}${cleanBase}-${Date.now().toString(36)}.md`);
	}

	async createNewRecord(options?: NewRecordOptions): Promise<TFile> {
		const settings = this.getSettings();
		const now = new Date();
		const dateISO = options?.date && isValidISODate(options.date) ? options.date : formatDateISO(now);
		const created = formatCreatedStamp(now);
		const source = options?.source ?? settings.defaultSource ?? settings.sources[0]?.label ?? "我的";

		const folderPath = getMonthFolderPath(settings.recordsFolder, dateISO);
		await this.ensureFolder(folderPath);

		const placeholderBase = `${formatDateCompact(dateISO)}-${formatTimeHM(now)}`;
		const filePath = this.getUniqueFilePath(folderPath, placeholderBase);

		const yamlLines: string[] = [
			"---",
			"type: record",
			`source: ${this.yamlQuote(source)}`,
			`date: ${dateISO}`,
			`created: ${this.yamlQuote(created)}`,
		];
		if (options?.tags && options.tags.length > 0) {
			yamlLines.push("tags:");
			for (const tag of options.tags) {
				const clean = normalizeTag(tag);
				if (clean) yamlLines.push(`  - ${this.yamlQuote(clean)}`);
			}
		} else {
			yamlLines.push("tags: []");
		}
		if (options?.people && options.people.length > 0) {
			yamlLines.push("people:");
			for (const p of options.people) {
				yamlLines.push(`  - "[[${p}]]"`);
			}
		} else {
			yamlLines.push("people: []");
		}
		if (options?.todoStatus) {
			yamlLines.push(`todo_status: ${options.todoStatus}`);
		}
		if (options?.projectStatus) {
			yamlLines.push(`project_status: ${options.projectStatus}`);
		}
		if (options?.highlight) {
			yamlLines.push("highlight: true");
		}
		if (options?.startDate && isValidISODate(options.startDate)) {
			yamlLines.push(`start_date: ${options.startDate}`);
		}
		if (options?.dueDate && isValidISODate(options.dueDate)) {
			yamlLines.push(`due_date: ${options.dueDate}`);
		}
		if (options?.doneDate && isValidISODate(options.doneDate)) {
			yamlLines.push(`done_date: ${options.doneDate}`);
		}
		if (options?.project) {
			yamlLines.push(`project: "[[${options.project}]]"`);
		}
		yamlLines.push("---", "");

		const file = await this.app.vault.create(filePath, yamlLines.join("\n"));
		this.freshDraftPaths.add(file.path);

		// Open full-screen without ever replacing the pinned CARD Workbench tab
		await openFileSafely(this.app, file);

		// Move cursor to body right after frontmatter
		window.setTimeout(() => {
			const view = this.app.workspace.getActiveViewOfType(MarkdownView);
			if (view && view.file?.path === file.path) {
				const editor = view.editor;
				const lastLine = Math.max(0, editor.lineCount() - 1);
				editor.setCursor({ line: lastLine, ch: editor.getLine(lastLine).length });
				editor.focus();
			}
		}, 80);

		return file;
	}

	private yamlQuote(val: string): string {
		if (/^[a-zA-Z0-9_\u4e00-\u9fa5-]+$/.test(val)) return val;
		return JSON.stringify(val);
	}

	async setTodoStatus(
		file: TFile,
		nextStatus: TodoStatus | null,
		current?: Pick<RecordEntry, "startDate" | "doneDate">
	): Promise<Partial<RecordEntry>> {
		const todayISO = formatDateISO(new Date());
		const patch: Partial<RecordEntry> = { todoStatus: nextStatus };

		let nextStart = current?.startDate ?? "";
		let nextDone = current?.doneDate ?? "";

		if (nextStatus === null) {
			patch.todoStatus = null;
		} else if (nextStatus === "doing") {
			if (!nextStart) {
				nextStart = todayISO;
				patch.startDate = todayISO;
			}
			if (nextDone) {
				nextDone = "";
				patch.doneDate = "";
			}
		} else if (nextStatus === "done") {
			nextDone = todayISO;
			patch.doneDate = todayISO;
		} else {
			if (nextDone) {
				nextDone = "";
				patch.doneDate = "";
			}
		}

		await this.updateFrontmatter(file, (fm) => {
			if (nextStatus === null) {
				delete fm.todo_status;
				delete fm.due_date;
				if (!fm.project_status) {
					delete fm.start_date;
					delete fm.done_date;
				}
				return;
			}
			fm.todo_status = nextStatus;
			if (nextStatus === "doing" && !fm.start_date) {
				fm.start_date = todayISO;
			}
			if (nextStatus === "done") {
				fm.done_date = todayISO;
			} else if (fm.done_date) {
				delete fm.done_date;
			}
		});
		return patch;
	}

	async setProjectStatus(
		file: TFile,
		nextStatus: ProjectStatus,
		current?: Pick<RecordEntry, "date" | "startDate" | "doneDate">
	): Promise<Partial<RecordEntry>> {
		const todayISO = formatDateISO(new Date());
		const patch: Partial<RecordEntry> = {
			projectStatus: nextStatus,
			isProject: true,
		};

		if (!current?.startDate) {
			const fallbackStart = current?.date || todayISO;
			patch.startDate = fallbackStart;
		}
		if (nextStatus === "done") {
			patch.doneDate = todayISO;
		} else if (current?.doneDate) {
			patch.doneDate = "";
		}

		await this.updateFrontmatter(file, (fm) => {
			fm.project_status = nextStatus;
			if (!fm.start_date) {
				fm.start_date = current?.date || todayISO;
			}
			if (nextStatus === "done") {
				fm.done_date = todayISO;
			} else if (fm.done_date) {
				delete fm.done_date;
			}
		});
		return patch;
	}

	async toggleProjectHighlight(file: TFile, nextHighlight: boolean): Promise<void> {
		await this.updateFrontmatter(file, (fm) => {
			if (nextHighlight) {
				fm.highlight = true;
			} else {
				delete fm.highlight;
			}
		});
	}

	async toggleTopicPin(file: TFile, topic: string): Promise<string[]> {
		const cleanTopic = normalizeTag(topic);
		if (!cleanTopic) return [];

		let nextPinned: string[] = [];
		await this.updateFrontmatter(file, (fm) => {
			const current = normalizeStringArray(fm.pinned_topics)
				.map(normalizeTag)
				.filter(Boolean);
			const set = new Set<string>(current);
			if (set.has(cleanTopic)) {
				set.delete(cleanTopic);
			} else {
				set.add(cleanTopic);
			}
			nextPinned = Array.from(set);
			if (nextPinned.length > 0) {
				fm.pinned_topics = nextPinned;
			} else {
				delete fm.pinned_topics;
			}
		});
		return nextPinned;
	}

	async updateFrontmatter(
		file: TFile,
		mutator: (fm: Record<string, unknown>) => void
	): Promise<void> {
		const cacheBefore = this.app.metadataCache.getFileCache(file);
		const oldDate =
			typeof cacheBefore?.frontmatter?.date === "string"
				? cacheBefore.frontmatter.date.trim()
				: "";

		let newDate = oldDate;
		await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
			mutator(fm);
			if (typeof fm.date === "string") {
				newDate = fm.date.trim();
			}
		});

		// If date changed and auto-move is enabled, move file to matching Records/YYYY-MM/
		const settings = this.getSettings();
		if (
			settings.autoMoveOnDateChange &&
			newDate &&
			isValidISODate(newDate) &&
			newDate !== oldDate
		) {
			await this.relocateFileForDate(file, oldDate, newDate);
		}
	}

	async relocateFileForDate(file: TFile, oldDateISO: string, newDateISO: string): Promise<void> {
		const settings = this.getSettings();
		const targetFolder = getMonthFolderPath(settings.recordsFolder, newDateISO);
		await this.ensureFolder(targetFolder);

		const oldCompact = oldDateISO && isValidISODate(oldDateISO) ? formatDateCompact(oldDateISO) : "";
		const newCompact = formatDateCompact(newDateISO);

		let nextBasename = file.basename;
		if (oldCompact && nextBasename.startsWith(`${oldCompact}-`)) {
			nextBasename = `${newCompact}-${nextBasename.slice(oldCompact.length + 1)}`;
		} else if (/^\d{8}-/.test(nextBasename)) {
			nextBasename = `${newCompact}-${nextBasename.slice(9)}`;
		}

		const targetPath = this.getUniqueFilePath(targetFolder, nextBasename, file.path);
		if (targetPath === file.path) return;

		const wasFresh = this.freshDraftPaths.has(file.path);
		const wasSettled = this.settledPaths.has(file.path);
		const oldPath = file.path;

		this.internalRenameTargets.add(targetPath);
		try {
			await this.app.fileManager.renameFile(file, targetPath);
		} finally {
			window.setTimeout(() => this.internalRenameTargets.delete(targetPath), 300);
		}

		if (wasFresh) {
			this.freshDraftPaths.delete(oldPath);
			this.freshDraftPaths.add(file.path);
		}
		if (wasSettled) {
			this.settledPaths.delete(oldPath);
			this.settledPaths.add(file.path);
		}

		new Notice(t().noticeMovedByDate(targetFolder));
	}

	/**
	 * Scheme B auto-naming:
	 * Renames placeholder YYYYMMDD-HHmm.md -> YYYYMMDD-<first N chars of body>.md
	 * If onBlur is true and body has no text (e.g. pure image/link), falls back to YYYYMMDD-HHmm-<first tag>.md.
	 */
	async maybeAutoRename(file: TFile, onBlur: boolean): Promise<void> {
		const settings = this.getSettings();
		if (!settings.autoRenameUntitled) return;
		if (this.settledPaths.has(file.path)) return;
		if (!isPlaceholderBasename(file.basename)) return;

		// Verify file still exists
		if (!this.app.vault.getAbstractFileByPath(file.path)) return;

		const content = await this.app.vault.cachedRead(file);
		const body = stripFrontmatter(content);
		const cache = this.app.metadataCache.getFileCache(file);
		const fm = (cache?.frontmatter ?? {}) as Record<string, unknown>;
		const isNativeUntitled = isNativeUntitledBasename(file.basename);
		const inRecords = isFileInFolder(file.path, settings.recordsFolder);
		const isTrackedNative = this.nativeUntitledPaths.has(file.path);

		const isEligibleRecord =
			fm.type === "record" ||
			(isNativeUntitled && (isTrackedNative || (inRecords && fm.type !== "person")));
		if (!isEligibleRecord) return;

		// Ensure native widget / untitled notes get standard CARD frontmatter before renaming
		const now = new Date(file.stat.ctime || Date.now());
		const dateStr =
			typeof fm.date === "string" && isValidISODate(fm.date)
				? fm.date
				: formatDateISO(now);
		const dateCompact = formatDateCompact(dateStr);

		if (fm.type !== "record" && body.trim().length > 0) {
			await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
				if (!frontmatter.type) frontmatter.type = "record";
				if (!frontmatter.source) {
					frontmatter.source = settings.defaultSource || settings.sources[0]?.label || "我的";
				}
				if (!frontmatter.date) frontmatter.date = dateStr;
				if (!frontmatter.created) frontmatter.created = formatCreatedStamp(now);
				if (!frontmatter.tags) frontmatter.tags = [];
				if (!frontmatter.people) frontmatter.people = [];
			});
		}

		const maxChars = Math.max(6, Math.min(40, settings.autoRenameMaxChars || 16));
		const snippet = extractSnippetTitle(body, maxChars);

		let desiredBase = "";
		if (snippet.length >= 2) {
			desiredBase = `${dateCompact}-${snippet}`;
		} else if (onBlur) {
			const tags = normalizeStringArray(fm.tags)
				.map(normalizeTag)
				.filter(Boolean);
			if (tags.length > 0 && body.trim().length > 0) {
				const firstTag = sanitizeFileName(tags[0]);
				if (firstTag) {
					desiredBase = isNativeUntitled
						? `${dateCompact}-${formatTimeHM(now)}-${firstTag}`
						: `${file.basename}-${firstTag}`;
				}
			} else if (isNativeUntitled && body.trim().length > 0) {
				desiredBase = `${dateCompact}-${formatTimeHM(now)}`;
			}
		}

		if (!desiredBase || desiredBase === file.basename) return;

		// For native untitled notes created outside Records/YYYY-MM/, also file into Records/YYYY-MM/
		let targetFolder = file.parent?.path ?? "";
		if (isNativeUntitled && (isTrackedNative || inRecords)) {
			targetFolder = getMonthFolderPath(settings.recordsFolder, dateStr);
			await this.ensureFolder(targetFolder);
		}
		const targetPath = this.getUniqueFilePath(targetFolder, desiredBase, file.path);
		if (targetPath === file.path) return;

		const oldPath = file.path;
		this.settledPaths.add(targetPath);
		this.freshDraftPaths.delete(oldPath);
		this.nativeUntitledPaths.delete(oldPath);
		this.internalRenameTargets.add(targetPath);

		try {
			await this.app.fileManager.renameFile(file, targetPath);
		} catch {
			this.settledPaths.delete(targetPath);
		} finally {
			window.setTimeout(() => this.internalRenameTargets.delete(targetPath), 300);
		}
	}

	async handleLeaveFile(file: TFile): Promise<void> {
		const pendingTimer = this.renameTimers.get(file.path);
		if (pendingTimer !== undefined) {
			window.clearTimeout(pendingTimer);
			this.renameTimers.delete(file.path);
		}

		if (!this.app.vault.getAbstractFileByPath(file.path)) return;

		// Check empty untouched draft cleanup first
		const settings = this.getSettings();
		if (settings.autoCleanupEmptyDraft && this.freshDraftPaths.has(file.path)) {
			const isEmpty = await this.isUntouchedEmptyDraft(file);
			if (isEmpty) {
				this.freshDraftPaths.delete(file.path);
				await this.app.fileManager.trashFile(file);
				return;
			}
		}

		// Otherwise perform Scheme B auto-rename if still placeholder
		await this.maybeAutoRename(file, true);
	}

	private async isUntouchedEmptyDraft(file: TFile): Promise<boolean> {
		if (!isPlaceholderBasename(file.basename)) return false;
		const content = await this.app.vault.cachedRead(file);
		const body = stripFrontmatter(content).trim();
		if (body.length > 0) return false;

		const cache = this.app.metadataCache.getFileCache(file);
		const fm = (cache?.frontmatter ?? {}) as Record<string, unknown>;
		if (normalizeStringArray(fm.tags).length > 0) return false;
		if (normalizeStringArray(fm.links).length > 0) return false;
		if (normalizeStringArray(fm.people).length > 0) return false;
		if (normalizeStringArray(fm.related).length > 0) return false;
		if (fm.todo_status || fm.project_status || fm.project) return false;
		return true;
	}

	markManuallyRenamed(oldPath: string, newPath: string): void {
		if (this.internalRenameTargets.has(newPath)) {
			this.internalRenameTargets.delete(newPath);
			return;
		}
		const timer = this.renameTimers.get(oldPath);
		if (timer !== undefined) {
			window.clearTimeout(timer);
			this.renameTimers.delete(oldPath);
		}
		this.freshDraftPaths.delete(oldPath);
		this.nativeUntitledPaths.delete(oldPath);
		if (!this.settledPaths.has(newPath)) {
			this.settledPaths.add(newPath);
		}
	}

	async openOrCreatePersonNote(personName: string): Promise<TFile> {
		const settings = this.getSettings();
		const cleanName = sanitizeFileName(personName);
		const peopleFolder = normalizeFolderPath(settings.peopleFolder) || "People";

		// Check if already exists anywhere via link resolution or People folder
		const directPath = normalizePath(`${peopleFolder}/${cleanName}.md`);
		const existingDirect = this.app.vault.getAbstractFileByPath(directPath);
		if (existingDirect instanceof TFile) {
			await openFileSafely(this.app, existingDirect);
			return existingDirect;
		}

		await this.ensureFolder(peopleFolder);
		const today = formatDateISO(new Date());
		const content = [
			"---",
			"type: person",
			`created: ${today}`,
			"---",
			"",
			`# ${cleanName}`,
			"",
		].join("\n");
		const created = await this.app.vault.create(directPath, content);
		new Notice(t().personNoteCreated(cleanName));
		await openFileSafely(this.app, created);
		return created;
	}

	async convertFileToRecord(file: TFile): Promise<void> {
		const settings = this.getSettings();
		const now = new Date();
		const defaultDate = formatDateISO(new Date(file.stat.ctime || now.getTime()));
		const defaultSource = settings.defaultSource || settings.sources[0]?.label || "我的";

		let finalDate = defaultDate;
		await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
			fm.type = "record";
			if (!fm.source) fm.source = defaultSource;
			if (!fm.date) {
				fm.date = defaultDate;
			} else if (typeof fm.date === "string" && isValidISODate(fm.date)) {
				finalDate = fm.date;
			}
			if (!fm.created) fm.created = formatCreatedStamp(new Date(file.stat.ctime || now.getTime()));
			if (!fm.tags) fm.tags = [];
			if (!fm.people) fm.people = [];
		});

		if (settings.autoMoveOnDateChange) {
			const targetFolder = getMonthFolderPath(settings.recordsFolder, finalDate);
			await this.ensureFolder(targetFolder);
			if ((file.parent?.path ?? "") !== targetFolder) {
				const targetPath = this.getUniqueFilePath(targetFolder, file.basename, file.path);
				await this.app.fileManager.renameFile(file, targetPath);
			}
		}

		new Notice(t().noticeConverted);
	}
}
