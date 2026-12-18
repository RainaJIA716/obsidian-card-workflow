import type { TFile } from "obsidian";

export const VIEW_TYPE_WORKBENCH = "card-workflow-workbench";

export type TodoStatus = "todo" | "doing" | "done" | "dropped";
export type ProjectStatus = "idea" | "doing" | "done" | "dropped";

export interface SourceOption {
	id: string;
	label: string;
	color: string;
}

export interface CardSettings {
	recordsFolder: string;
	peopleFolder: string;
	sources: SourceOption[];
	defaultSource: string;
	presetTags: string[];
	autoRenameUntitled: boolean;
	autoRenameMaxChars: number;
	autoMoveOnDateChange: boolean;
	autoCleanupEmptyDraft: boolean;
	hideNativeProperties: boolean;
	openWorkbenchOnStartup: boolean;
	pinWorkbench: boolean;
	projectSourceMigrated: boolean;
}

export const DEFAULT_SOURCES: SourceOption[] = [
	{ id: "mine", label: "我的", color: "#3b82f6" },
	{ id: "seen", label: "我看到的", color: "#f59e0b" },
	{ id: "project", label: "项目", color: "#8b5cf6" },
];

export const DEFAULT_PRESET_TAGS: string[] = [
	"内容",
	"商业",
	"美食",
	"游戏",
];

export const DEFAULT_SETTINGS: CardSettings = {
	recordsFolder: "Records",
	peopleFolder: "People",
	sources: DEFAULT_SOURCES.map((s) => ({ ...s })),
	defaultSource: "我的",
	presetTags: [...DEFAULT_PRESET_TAGS],
	autoRenameUntitled: true,
	autoRenameMaxChars: 16,
	autoMoveOnDateChange: true,
	autoCleanupEmptyDraft: true,
	hideNativeProperties: true,
	openWorkbenchOnStartup: true,
	pinWorkbench: true,
	projectSourceMigrated: false,
};

export type DatePreset = "all" | "today" | "week" | "month" | "last-month" | "day" | "custom";

export interface RecordEntry {
	file: TFile;
	path: string;
	basename: string;
	isRecord: boolean;
	source: string;
	date: string; // YYYY-MM-DD
	created: string; // YYYY-MM-DD HH:mm
	tags: string[];
	pinnedTopics: string[]; // normalized topic tags where this note is pinned
	links: string[];
	people: string[]; // normalized person names (without [[ ]])
	related: string[]; // normalized link targets (without [[ ]])
	inlineLinks: string[]; // wikilinks from body
	bodyPreview: string; // plain preview text
	bodyFirstLine: string;
	images: string[]; // embedded image link targets or URLs
	displayTitle: string | null; // null if untitled (Scheme B auto-named)
	hasCustomTitle: boolean;
	mtime: number;
	todoStatus: TodoStatus | null;
	projectStatus: ProjectStatus | null;
	isProject: boolean;
	highlight: boolean;
	startDate: string; // YYYY-MM-DD or ""
	dueDate: string; // YYYY-MM-DD or ""
	doneDate: string; // YYYY-MM-DD or ""
	project: string; // normalized linked project name (without [[ ]]) or ""
}

export interface ProjectStat {
	name: string;
	path: string;
	entry: RecordEntry;
	status: ProjectStatus;
	highlight: boolean;
	todos: RecordEntry[];
	relatedDocs: RecordEntry[];
	todoCounts: { todo: number; doing: number; done: number; dropped: number };
	progressDone: number;
	progressTotal: number;
}

export interface TopicStat {
	tag: string;
	count: number;
	latestDate: string;
	sourceCounts: Record<string, number>;
}

export interface PersonStat {
	name: string;
	count: number;
	latestDate: string;
	file: TFile | null; // resolved People note if exists
	records: RecordEntry[];
}

export interface RelatedDocItem {
	target: string; // display name / target
	file: TFile | null;
	entry: RecordEntry | null;
	reason: "frontmatter" | "body" | "backlink" | "shared-person";
	sharedPeople?: string[];
}

export interface DocRelations {
	targetPath: string;
	targetName: string;
	entry: RecordEntry | null;
	file: TFile | null;
	outgoing: RelatedDocItem[];
	incoming: RelatedDocItem[];
	bySharedPerson: RelatedDocItem[];
}

export type WorkbenchTab = "timeline" | "todos" | "projects" | "topics" | "relations";
export type RelationsSubTab = "people" | "docs";

export interface WorkbenchJumpTarget {
	tab: WorkbenchTab;
	relationsSubTab?: RelationsSubTab;
	personName?: string;
	docPath?: string;
	tag?: string;
	date?: string;
	projectPath?: string;
	projectName?: string;
}
