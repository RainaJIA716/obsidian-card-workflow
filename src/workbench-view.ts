import { ItemView, Menu, Notice, Platform, setIcon, TFile, type WorkspaceLeaf } from "obsidian";
import { t } from "./i18n";
import type { CardIndexStore } from "./index-store";
import type { NewRecordOptions, RecordManager } from "./record-manager";
import {
	VIEW_TYPE_WORKBENCH,
	type CardSettings,
	type DatePreset,
	type ProjectStat,
	type ProjectStatus,
	type RecordEntry,
	type RelatedDocItem,
	type RelationsSubTab,
	type TodoStatus,
	type WorkbenchJumpTarget,
	type WorkbenchTab,
} from "./types";
import {
	buildMonthGrid,
	formatDateISO,
	formatLinkLabel,
	getDateRangeForPreset,
	openFileSafely,
	pad2,
} from "./utils";

export interface WorkbenchHost {
	getSettings: () => CardSettings;
	saveSettings: () => Promise<void>;
	store: CardIndexStore;
	manager: RecordManager;
}

interface BreadcrumbItem {
	kind: "person" | "doc";
	label: string;
	value: string; // personName or filePath
}

interface RecordCardOptions {
	fromRelationsContext?: boolean;
	topicPinContext?: { topic: string; isPinned: boolean };
	showDateInMeta?: boolean;
	relativeToYear?: number;
}

export class CardWorkbenchView extends ItemView {
	private host: WorkbenchHost;
	private unsubscribe: (() => void) | null = null;

	// Navigation state
	private activeTab: WorkbenchTab = "timeline";

	// Timeline tab filter state (Calendar-driven time + Source + Search)
	private selectedDay = ""; // YYYY-MM-DD when a day is picked in calendar
	private selectedMonth = ""; // YYYY-MM when whole month is picked in calendar
	private onThisDayAnchor = ""; // YYYY-MM-DD when "On this day (past years)" is active
	private selectedSource = ""; // "" = all
	private searchQuery = "";
	private calYear = new Date().getFullYear();
	private calMonth = new Date().getMonth() + 1;
	private calMode: "days" | "months" | "years" = "days";
	private calYearPageStart: number | null = null;
	private mobileCalendarCollapsed = false;

	// Mobile-only progressive disclosure states (keeps desktop 100% untouched)
	private mobileTimelineCalOpen = false;
	private mobileTimelineSearchOpen = false;
	private mobileTodoFilterOpen = false;
	private mobileProjectSearchOpen = false;
	private mobileProjectDetailOpen = false;
	private mobileTopicFilterOpen = false;

	// Topics tab state
	private activeTopic: string | null = null;
	private topicSearchQuery = "";
	private topicDatePreset: DatePreset = "all";
	private topicSource = "";

	// Todos tab state
	private todoStatusFilter: "active" | "all" | TodoStatus = "active";
	private todoProjectFilter = ""; // "" = all, "__none__" = unassigned, else project path
	private todoYearFilter: number | null = null;
	private todoMonthFilter: number | null = null;
	private todoCalYear: number = new Date().getFullYear();
	private todoCalMonth: number = new Date().getMonth() + 1;
	private todoChartCollapsed = Platform.isMobile;
	private draggingTodoPath: string | null = null;
	private todoSearchQuery = "";

	// Projects tab state
	private projectStatusFilter: "all" | ProjectStatus = "doing";
	private projectOnlyHighlight = false;
	private projectYearFilter: number | null = null;
	private projectMonthFilter: number | null = null;
	private projectChartYear: number = new Date().getFullYear();
	private projectChartCollapsed = true;
	private projectSearchQuery = "";
	private selectedProjectPath: string | null = null;
	private projectDetailSubTab: "todos" | "docs" = "todos";

	// Relations tab state
	private relationsSubTab: RelationsSubTab = "people";
	private selectedPerson: string | null = null;
	private personTagFilter = "";
	private selectedDocPath: string | null = null;
	private docSearchQuery = "";
	private breadcrumbs: BreadcrumbItem[] = [];

	constructor(leaf: WorkspaceLeaf, host: WorkbenchHost) {
		super(leaf);
		this.host = host;
	}

	getViewType(): string {
		return VIEW_TYPE_WORKBENCH;
	}

	getDisplayText(): string {
		return t().workbenchTitle;
	}

	getIcon(): string {
		return "layers";
	}

	async onOpen(): Promise<void> {
		this.unsubscribe = this.host.store.onChange(() => {
			this.render();
		});
		this.render();
	}

	async onClose(): Promise<void> {
		if (this.unsubscribe) {
			this.unsubscribe();
			this.unsubscribe = null;
		}
	}

	jumpTo(target: WorkbenchJumpTarget): void {
		this.activeTab = target.tab;
		if (target.tab === "timeline") {
			if (target.tag) {
				this.activeTab = "topics";
				this.activeTopic = target.tag;
			} else if (target.date) {
				this.selectedDay = target.date;
				this.selectedMonth = "";
				this.onThisDayAnchor = "";
				this.calMode = "days";
				this.calYearPageStart = null;
				const parts = target.date.split("-");
				if (parts.length === 3) {
					this.calYear = Number(parts[0]) || this.calYear;
					this.calMonth = Number(parts[1]) || this.calMonth;
				}
			}
		} else if (target.tab === "topics") {
			this.activeTopic = target.tag ?? null;
		} else if (target.tab === "projects") {
			if (target.projectPath) {
				this.selectedProjectPath = target.projectPath;
				this.mobileProjectDetailOpen = true;
			} else if (target.projectName) {
				const matched = this.host.store
					.getProjects()
					.find(
						(p) =>
							p.entry.basename === target.projectName ||
							p.name === target.projectName
					);
				if (matched) {
					this.selectedProjectPath = matched.path;
					this.mobileProjectDetailOpen = true;
				}
			}
		} else if (target.tab === "relations") {
			this.relationsSubTab = target.relationsSubTab ?? (target.docPath ? "docs" : "people");
			if (target.personName) {
				this.relationsSubTab = "people";
				this.selectedPerson = target.personName;
				this.personTagFilter = "";
				this.breadcrumbs = [{ kind: "person", label: `@${target.personName}`, value: target.personName }];
			}
			if (target.docPath) {
				this.relationsSubTab = "docs";
				this.selectedDocPath = target.docPath;
				const entry = this.host.store.getEntry(target.docPath);
				const label =
					entry?.displayTitle ||
					entry?.bodyFirstLine.slice(0, 18) ||
					entry?.basename ||
					target.docPath;
				this.breadcrumbs = [{ kind: "doc", label, value: target.docPath }];
			}
		}
		this.render();
	}

	render(): void {
		const container = this.contentEl;
		const strings = t();

		// Preserve search input focus if user is typing in search bar
		const activeEl = container.ownerDocument.activeElement;
		const activeInput = activeEl && activeEl.tagName === "INPUT" ? (activeEl as HTMLInputElement) : null;
		const activeSearchRole = activeInput ? activeInput.dataset.cardSearch ?? null : null;
		const selectionStart = activeInput ? activeInput.selectionStart : null;

		container.empty();
		container.addClass("card-wb-root");

		// ---- Top Shell Header (aligned with body max-width across all screen sizes) ----
		const header = container.createDiv({ cls: "card-wb-header" });
		const headerInner = header.createDiv({ cls: "card-wb-header-inner" });

		const tabs = headerInner.createDiv({ cls: "card-wb-tabs" });
		const tabDefs: Array<{ id: WorkbenchTab; label: string; icon: string }> = [
			{ id: "timeline", label: strings.tabTimeline, icon: "calendar-days" },
			{ id: "todos", label: strings.tabTodos, icon: "check-square" },
			{ id: "projects", label: strings.tabProjects, icon: "folder-kanban" },
			{ id: "topics", label: strings.tabTopics, icon: "hash" },
			{ id: "relations", label: strings.tabRelations, icon: "git-fork" },
		];
		for (const def of tabDefs) {
			const btn = tabs.createEl("button", {
				cls: `card-wb-tab ${this.activeTab === def.id ? "is-active" : ""}`,
				attr: { type: "button" },
			});
			const ico = btn.createSpan({ cls: "card-wb-tab-icon" });
			setIcon(ico, def.icon);
			btn.createSpan({ text: def.label });
			btn.addEventListener("click", () => {
				this.activeTab = def.id;
				this.render();
			});
		}

		const activeDateForNew = this.getActiveSelectedDate();
		const newBtn = headerInner.createEl("button", {
			cls: "card-wb-new-btn",
			attr: { type: "button" },
		});
		const plusIco = newBtn.createSpan({ cls: "card-wb-new-icon" });
		setIcon(plusIco, "plus");
		newBtn.createSpan({
			text: activeDateForNew
				? `${strings.newRecordBtn} · ${activeDateForNew.slice(5)}`
				: strings.newRecordBtn,
		});
		newBtn.addEventListener("click", () => {
			const opts: NewRecordOptions = {};
			const todayISO = formatDateISO(new Date());
			if (activeDateForNew) {
				opts.date = activeDateForNew;
			}
			if (this.activeTab === "todos") {
				const st: TodoStatus =
					this.todoStatusFilter === "active" || this.todoStatusFilter === "all"
						? "todo"
						: this.todoStatusFilter;
				opts.todoStatus = st;
				if (st === "doing") opts.startDate = todayISO;
				if (st === "done") opts.doneDate = todayISO;
				if (this.todoProjectFilter && this.todoProjectFilter !== "__none__") {
					const proj = this.host.store
						.getProjects()
						.find((p) => p.path === this.todoProjectFilter);
					if (proj) opts.project = proj.entry.basename;
				}
			} else if (this.activeTab === "projects") {
				const settings = this.host.getSettings();
				const projSrc =
					settings.sources.find(
						(s) => s.id === "project" || s.label === "项目" || s.label.toLowerCase() === "project"
					)?.label ?? "项目";
				const pStatus: ProjectStatus =
					this.projectStatusFilter === "all" ? "doing" : this.projectStatusFilter;
				opts.source = projSrc;
				opts.projectStatus = pStatus;
				opts.startDate = todayISO;
				if (pStatus === "done") opts.doneDate = todayISO;
				if (this.projectOnlyHighlight) opts.highlight = true;
			} else if (this.activeTab === "topics") {
				if (this.activeTopic) opts.tags = [this.activeTopic];
				if (this.topicSource) opts.source = this.topicSource;
			} else if (this.activeTab === "relations") {
				if (this.relationsSubTab === "people" && this.selectedPerson) {
					opts.people = [this.selectedPerson];
				}
			}
			void this.host.manager.createNewRecord(opts);
		});

		// ---- Main Body ----
		const body = container.createDiv({ cls: "card-wb-body" });
		if (this.activeTab === "timeline") {
			this.renderTimelineTab(body);
		} else if (this.activeTab === "todos") {
			this.renderTodosTab(body);
		} else if (this.activeTab === "projects") {
			this.renderProjectsTab(body);
		} else if (this.activeTab === "topics") {
			this.renderTopicsTab(body);
		} else {
			this.renderRelationsTab(body);
		}

		// Restore search input focus if re-rendered while typing
		if (activeSearchRole) {
			const input = container.querySelector<HTMLInputElement>(
				`input[data-card-search="${activeSearchRole}"]`
			);
			if (input) {
				input.focus();
				if (selectionStart !== null) {
					input.setSelectionRange(selectionStart, selectionStart);
				}
			}
		}
	}

	// =========================================================================
	// TAB 1: TIMELINE (Always-on Calendar + Compact Source/Search Toolbar)
	// =========================================================================

	private renderTimelineTab(root: HTMLElement): void {
		const strings = t();
		const settings = this.host.getSettings();
		const allRecords = this.host.store.getRecords();

		// Pre-filter by source & search so calendar dots reflect active source/search too
		const sourceAndSearchMatched = this.filterRecords(allRecords, {
			datePreset: "all",
			tags: new Set(),
			tagMode: "and",
			source: this.selectedSource,
			query: this.searchQuery,
		});

		// Apply calendar day, month, or "On this day (past years)" scope
		const todayISO = formatDateISO(new Date());
		let filtered = sourceAndSearchMatched;
		if (this.onThisDayAnchor) {
			const anchorYear = Number(this.onThisDayAnchor.slice(0, 4));
			const anchorMMDD = this.onThisDayAnchor.slice(5);
			filtered = filtered.filter(
				(r) =>
					r.date.length === 10 &&
					r.date.slice(5) === anchorMMDD &&
					Number(r.date.slice(0, 4)) < anchorYear
			);
		} else if (this.selectedDay) {
			filtered = filtered.filter((r) => r.date === this.selectedDay);
		} else if (this.selectedMonth) {
			filtered = filtered.filter((r) => r.date.startsWith(this.selectedMonth));
		}

		// Two-column split on desktop; flomo-style single-bar + on-demand calendar/search on mobile
		if (Platform.isMobile) {
			const mobileBar = root.createDiv({ cls: "card-m-toolbar" });
			const srcStrip = mobileBar.createDiv({ cls: "card-m-hstrip" });
			const allSrcBtn = srcStrip.createEl("button", {
				cls: `card-filter-pill ${this.selectedSource === "" ? "is-active" : ""}`,
				text: strings.all,
				attr: { type: "button" },
			});
			allSrcBtn.addEventListener("click", () => {
				this.selectedSource = "";
				this.render();
			});
			for (const src of settings.sources) {
				const btn = srcStrip.createEl("button", {
					cls: `card-filter-pill ${this.selectedSource === src.label ? "is-active" : ""}`,
					attr: { type: "button" },
				});
				const dot = btn.createSpan({ cls: "card-dot" });
				dot.setCssProps({ "--card-dot-color": src.color });
				btn.createSpan({ text: src.label });
				btn.addEventListener("click", () => {
					this.selectedSource = this.selectedSource === src.label ? "" : src.label;
					this.render();
				});
			}

			const iconTools = mobileBar.createDiv({ cls: "card-m-tool-icons" });
			const hasDateScope = Boolean(this.selectedDay || this.selectedMonth || this.onThisDayAnchor);
			const calToggleBtn = iconTools.createEl("button", {
				cls: `card-m-icon-btn ${this.mobileTimelineCalOpen || hasDateScope ? "is-active" : ""}`,
				attr: { type: "button", "aria-label": strings.calendarToggle, title: strings.calendarToggle },
			});
			setIcon(calToggleBtn, "calendar-days");
			calToggleBtn.addEventListener("click", () => {
				this.mobileTimelineCalOpen = !this.mobileTimelineCalOpen;
				this.render();
			});

			const searchToggleBtn = iconTools.createEl("button", {
				cls: `card-m-icon-btn ${this.mobileTimelineSearchOpen || this.searchQuery.trim() ? "is-active" : ""}`,
				attr: { type: "button", "aria-label": strings.searchPlaceholder },
			});
			setIcon(searchToggleBtn, "search");
			searchToggleBtn.addEventListener("click", () => {
				this.mobileTimelineSearchOpen = !this.mobileTimelineSearchOpen;
				this.render();
			});

			if (this.mobileTimelineSearchOpen || this.searchQuery.trim()) {
				const searchDrawer = root.createDiv({ cls: "card-m-drawer" });
				const searchInput = searchDrawer.createEl("input", {
					cls: "card-search-input",
					attr: {
						type: "text",
						placeholder: strings.searchPlaceholder,
						value: this.searchQuery,
						"data-card-search": "timeline",
					},
				});
				searchInput.addEventListener("input", () => {
					this.searchQuery = searchInput.value;
					this.render();
				});
			}

			if (this.mobileTimelineCalOpen) {
				const calDrawer = root.createDiv({ cls: "card-cal-col" });
				this.renderMiniCalendar(calDrawer, sourceAndSearchMatched);
				this.renderOnThisDayBar(calDrawer, sourceAndSearchMatched, todayISO);
			} else {
				// On mobile, only surface On-This-Day if past years actually have records (zero empty clutter!)
				const anchorISO = this.onThisDayAnchor || this.selectedDay || todayISO;
				const anchorYear = Number(anchorISO.slice(0, 4));
				const anchorMMDD = anchorISO.slice(5);
				let pastCount = 0;
				for (const r of sourceAndSearchMatched) {
					if (
						r.date.length === 10 &&
						r.date.slice(5) === anchorMMDD &&
						Number(r.date.slice(0, 4)) < anchorYear
					) {
						pastCount += 1;
					}
				}
				if (pastCount > 0 || this.onThisDayAnchor) {
					this.renderOnThisDayBar(root, sourceAndSearchMatched, todayISO);
				}
			}

			this.renderTimelineStreamBody(root, filtered);
			return;
		}

		// Desktop two-column split: Left = Calendar, Right = Toolbar + Stream
		const split = root.createDiv({ cls: "card-cal-split" });

		// Left sticky column: always-on Calendar + On-This-Day shortcut
		const calCol = split.createDiv({ cls: "card-cal-col" });
		this.renderMiniCalendar(calCol, sourceAndSearchMatched);
		this.renderOnThisDayBar(calCol, sourceAndSearchMatched, todayISO);

		// Right main column: compact single-row toolbar + status bar + card stream
		const streamCol = split.createDiv({ cls: "card-cal-stream-col" });

		const toolbar = streamCol.createDiv({ cls: "card-tl-toolbar" });
		const srcGroup = toolbar.createDiv({ cls: "card-pill-group" });
		const allSrcBtn = srcGroup.createEl("button", {
			cls: `card-filter-pill ${this.selectedSource === "" ? "is-active" : ""}`,
			text: strings.all,
			attr: { type: "button" },
		});
		allSrcBtn.addEventListener("click", () => {
			this.selectedSource = "";
			this.render();
		});
		for (const src of settings.sources) {
			const btn = srcGroup.createEl("button", {
				cls: `card-filter-pill ${this.selectedSource === src.label ? "is-active" : ""}`,
				attr: { type: "button" },
			});
			const dot = btn.createSpan({ cls: "card-dot" });
			dot.setCssProps({ "--card-dot-color": src.color });
			btn.createSpan({ text: src.label });
			btn.addEventListener("click", () => {
				this.selectedSource = this.selectedSource === src.label ? "" : src.label;
				this.render();
			});
		}

		const searchWrap = toolbar.createDiv({ cls: "card-tl-search-wrap" });
		const searchInput = searchWrap.createEl("input", {
			cls: "card-search-input",
			attr: {
				type: "text",
				placeholder: strings.searchPlaceholder,
				value: this.searchQuery,
				"data-card-search": "timeline",
			},
		});
		searchInput.addEventListener("input", () => {
			this.searchQuery = searchInput.value;
			this.render();
		});

		this.renderTimelineStreamBody(streamCol, filtered);
	}

	private renderTimelineStreamBody(streamCol: HTMLElement, filtered: RecordEntry[]): void {
		const strings = t();

		// Status & active date scope row
		const countBar = streamCol.createDiv({ cls: "card-summary-bar" });
		const leftMeta = countBar.createDiv({ cls: "card-summary-left" });
		if (this.onThisDayAnchor) {
			const mmdd = this.onThisDayAnchor.slice(5);
			const pill = leftMeta.createEl("button", {
				cls: "card-active-scope-pill",
				text: `${strings.onThisDayScope(mmdd)} ×`,
				attr: { type: "button" },
			});
			pill.addEventListener("click", () => {
				this.onThisDayAnchor = "";
				this.render();
			});
		} else if (this.selectedDay) {
			const pill = leftMeta.createEl("button", {
				cls: "card-active-scope-pill",
				text: `${this.selectedDay} ×`,
				attr: { type: "button" },
			});
			pill.addEventListener("click", () => {
				this.selectedDay = "";
				this.render();
			});
		} else if (this.selectedMonth) {
			const parts = this.selectedMonth.split("-");
			const label = strings.monthFormat(Number(parts[0]), Number(parts[1]));
			const pill = leftMeta.createEl("button", {
				cls: "card-active-scope-pill",
				text: `${label} ×`,
				attr: { type: "button" },
			});
			pill.addEventListener("click", () => {
				this.selectedMonth = "";
				this.render();
			});
		}
		leftMeta.createSpan({ text: strings.recordCount(filtered.length) });

		const hasFilters = Boolean(
			this.onThisDayAnchor ||
				this.selectedDay ||
				this.selectedMonth ||
				this.selectedSource ||
				this.searchQuery.trim()
		);
		if (hasFilters) {
			const clearBtn = countBar.createEl("button", {
				cls: "card-mini-btn card-summary-clear",
				text: strings.clearFilters,
				attr: { type: "button" },
			});
			clearBtn.addEventListener("click", () => {
				this.onThisDayAnchor = "";
				this.selectedDay = "";
				this.selectedMonth = "";
				this.selectedSource = "";
				this.searchQuery = "";
				this.render();
			});
		}

		if (filtered.length === 0) {
			if (this.onThisDayAnchor) {
				const parts = this.onThisDayAnchor.split("-");
				this.renderEmptyState(
					streamCol,
					strings.emptyOnThisDay(Number(parts[1]), Number(parts[2])),
					""
				);
				return;
			}
			const activeDate = this.getActiveSelectedDate();
			this.renderEmptyState(
				streamCol,
				strings.emptyTimeline,
				strings.emptyTimelineHint,
				activeDate
					? {
							label: `+ ${strings.newForDateBtn(activeDate)}`,
							onClick: () => {
								void this.host.manager.createNewRecord({ date: activeDate });
							},
						}
					: undefined
			);
			return;
		}

		const relativeToYear = this.onThisDayAnchor
			? Number(this.onThisDayAnchor.slice(0, 4))
			: undefined;
		this.renderGroupedCardStream(streamCol, filtered, { relativeToYear });
	}

	private renderOnThisDayBar(
		parent: HTMLElement,
		recordsPool: RecordEntry[],
		todayISO: string
	): void {
		const strings = t();
		const anchorISO = this.onThisDayAnchor || this.selectedDay || todayISO;
		const parts = anchorISO.split("-");
		const anchorYear = Number(parts[0]);
		const anchorMonth = Number(parts[1]);
		const anchorDay = Number(parts[2]);
		const anchorMMDD = anchorISO.slice(5);

		let pastCount = 0;
		for (const r of recordsPool) {
			if (
				r.date.length === 10 &&
				r.date.slice(5) === anchorMMDD &&
				Number(r.date.slice(0, 4)) < anchorYear
			) {
				pastCount += 1;
			}
		}

		const isActive = Boolean(this.onThisDayAnchor);
		const isToday = anchorISO === todayISO;
		const label = isToday
			? strings.onThisDayToday
			: strings.onThisDayDate(anchorMonth, anchorDay);

		const btn = parent.createEl("button", {
			cls: [
				"card-throwback-btn",
				isActive ? "is-active" : "",
				pastCount > 0 ? "has-records" : "",
			]
				.filter(Boolean)
				.join(" "),
			attr: { type: "button", title: strings.onThisDayHint },
		});

		const left = btn.createSpan({ cls: "card-throwback-left" });
		const ico = left.createSpan({ cls: "card-throwback-icon" });
		setIcon(ico, "history");
		left.createSpan({ cls: "card-throwback-label", text: label });

		btn.createSpan({
			cls: `card-throwback-count ${pastCount > 0 ? "has-records" : ""}`,
			text: String(pastCount),
		});

		btn.addEventListener("click", () => {
			if (this.onThisDayAnchor) {
				this.onThisDayAnchor = "";
			} else {
				this.selectedMonth = "";
				this.onThisDayAnchor = anchorISO;
			}
			this.render();
		});
	}

	private getActiveSelectedDate(): string | null {
		if (this.activeTab !== "timeline") return null;
		if (this.selectedDay) return this.selectedDay;
		return null;
	}

	private renderMiniCalendar(parent: HTMLElement, recordsForDots: RecordEntry[]): void {
		const strings = t();
		const dateCounts = this.host.store.getDateCounts(recordsForDots);
		const monthCounts = new Map<string, number>();
		const yearCounts = new Map<number, number>();
		for (const rec of recordsForDots) {
			if (rec.date.length >= 7) {
				const ym = rec.date.slice(0, 7);
				monthCounts.set(ym, (monthCounts.get(ym) ?? 0) + 1);
				const y = Number(rec.date.slice(0, 4));
				if (y) yearCounts.set(y, (yearCounts.get(y) ?? 0) + 1);
			}
		}

		const now = new Date();
		const nowYear = now.getFullYear();
		const nowMonth = now.getMonth() + 1;
		const todayISO = formatDateISO(now);
		const displayedMonthKey = `${this.calYear}-${pad2(this.calMonth)}`;
		const isMonthActive = !this.selectedDay && this.selectedMonth === displayedMonthKey;
		const yearPageStart = this.calYearPageStart ?? Math.floor(this.calYear / 10) * 10;

		const cal = parent.createDiv({ cls: "card-calendar" });
		const nav = cal.createDiv({ cls: "card-cal-nav" });

		// Left title button (drills down: days -> months -> years, and back)
		const titleBtn = nav.createEl("button", {
			cls: `card-cal-title-btn ${this.calMode !== "days" ? "is-active" : ""}`,
			attr: {
				type: "button",
				title:
					this.calMode === "days"
						? strings.switchYearMonthHint
						: this.calMode === "months"
							? strings.switchYearHint
							: strings.backToCalendar,
			},
		});
		if (this.calMode === "days") {
			titleBtn.createSpan({ text: strings.monthFormat(this.calYear, this.calMonth) });
			const caret = titleBtn.createSpan({ cls: "card-cal-title-caret" });
			setIcon(caret, "chevron-down");
			titleBtn.addEventListener("click", () => {
				this.calMode = "months";
				this.render();
			});
		} else if (this.calMode === "months") {
			titleBtn.createSpan({ text: strings.yearFormat(this.calYear) });
			const caret = titleBtn.createSpan({ cls: "card-cal-title-caret" });
			setIcon(caret, "chevron-down");
			titleBtn.addEventListener("click", () => {
				this.calYearPageStart = Math.floor(this.calYear / 10) * 10;
				this.calMode = "years";
				this.render();
			});
		} else {
			titleBtn.createSpan({ text: `${yearPageStart} – ${yearPageStart + 11}` });
			titleBtn.addEventListener("click", () => {
				this.calMode = "months";
				this.render();
			});
		}

		const navControls = nav.createDiv({ cls: "card-cal-controls" });

		const prevBtn = navControls.createEl("button", {
			cls: "card-cal-nav-btn",
			attr: { type: "button" },
		});
		setIcon(prevBtn, "chevron-left");
		prevBtn.addEventListener("click", () => {
			if (this.calMode === "days") {
				if (this.calMonth === 1) {
					this.calMonth = 12;
					this.calYear -= 1;
				} else {
					this.calMonth -= 1;
				}
				if (this.selectedMonth) {
					this.selectedMonth = `${this.calYear}-${pad2(this.calMonth)}`;
				}
			} else if (this.calMode === "months") {
				this.calYear -= 1;
			} else {
				this.calYearPageStart = yearPageStart - 12;
			}
			this.render();
		});

		const todayBtn = navControls.createEl("button", {
			cls: "card-cal-today-btn",
			text: strings.today,
			attr: { type: "button" },
		});
		todayBtn.addEventListener("click", () => {
			const cur = new Date();
			this.calYear = cur.getFullYear();
			this.calMonth = cur.getMonth() + 1;
			this.calYearPageStart = null;
			this.onThisDayAnchor = "";
			if (this.calMode !== "days") {
				this.calMode = "days";
			} else {
				this.selectedMonth = "";
				this.selectedDay = this.selectedDay === todayISO ? "" : todayISO;
			}
			this.render();
		});

		const nextBtn = navControls.createEl("button", {
			cls: "card-cal-nav-btn",
			attr: { type: "button" },
		});
		setIcon(nextBtn, "chevron-right");
		nextBtn.addEventListener("click", () => {
			if (this.calMode === "days") {
				if (this.calMonth === 12) {
					this.calMonth = 1;
					this.calYear += 1;
				} else {
					this.calMonth += 1;
				}
				if (this.selectedMonth) {
					this.selectedMonth = `${this.calYear}-${pad2(this.calMonth)}`;
				}
			} else if (this.calMode === "months") {
				this.calYear += 1;
			} else {
				this.calYearPageStart = yearPageStart + 12;
			}
			this.render();
		});

		const foldBtn = navControls.createEl("button", {
			cls: "card-cal-nav-btn card-cal-mobile-fold",
			attr: {
				type: "button",
				"aria-label": this.mobileCalendarCollapsed ? strings.expandMeta : strings.collapseMeta,
			},
		});
		setIcon(foldBtn, this.mobileCalendarCollapsed ? "chevron-down" : "chevron-up");
		foldBtn.addEventListener("click", () => {
			this.mobileCalendarCollapsed = !this.mobileCalendarCollapsed;
			this.render();
		});

		if (this.mobileCalendarCollapsed) {
			cal.addClass("is-mobile-collapsed");
		}

		// ---- MODE: MONTHS PICKER (3x4) ----
		if (this.calMode === "months") {
			const picker = cal.createDiv({ cls: "card-cal-picker-grid" });
			let activeMonthsInYear = 0;
			let totalInYear = 0;

			for (let m = 1; m <= 12; m++) {
				const ym = `${this.calYear}-${pad2(m)}`;
				const count = monthCounts.get(ym) ?? 0;
				if (count > 0) {
					activeMonthsInYear += 1;
					totalInYear += count;
				}
				const isCurrentMonth = this.calYear === nowYear && m === nowMonth;
				const isDisplayed = m === this.calMonth;

				const cellBtn = picker.createEl("button", {
					cls: [
						"card-cal-picker-cell",
						isCurrentMonth ? "is-today" : "",
						isDisplayed ? "is-selected" : "",
						count > 0 ? "has-records" : "",
					]
						.filter(Boolean)
						.join(" "),
					attr: {
						type: "button",
						title: count > 0 ? `${strings.monthFormat(this.calYear, m)} · ${strings.recordCount(count)}` : strings.monthFormat(this.calYear, m),
					},
				});
				cellBtn.createSpan({ cls: "card-cal-picker-label", text: strings.monthNames[m - 1] });
				const indicator = cellBtn.createDiv({ cls: "card-cal-dots" });
				if (count > 0) {
					indicator.createSpan({ cls: "card-cal-dot" });
				}
				cellBtn.addEventListener("click", () => {
					this.calMonth = m;
					if (this.selectedMonth) {
						this.selectedMonth = ym;
					}
					this.calMode = "days";
					this.render();
				});
			}

			const footerBtn = cal.createEl("button", {
				cls: "card-cal-footer",
				text: strings.yearSummary(activeMonthsInYear, totalInYear),
				attr: { type: "button", title: strings.backToCalendar },
			});
			footerBtn.addEventListener("click", () => {
				this.calMode = "days";
				this.render();
			});
			return;
		}

		// ---- MODE: YEARS PICKER (3x4) ----
		if (this.calMode === "years") {
			const picker = cal.createDiv({ cls: "card-cal-picker-grid" });
			for (let i = 0; i < 12; i++) {
				const y = yearPageStart + i;
				const count = yearCounts.get(y) ?? 0;
				const isCurrentYear = y === nowYear;
				const isDisplayed = y === this.calYear;

				const cellBtn = picker.createEl("button", {
					cls: [
						"card-cal-picker-cell",
						isCurrentYear ? "is-today" : "",
						isDisplayed ? "is-selected" : "",
						count > 0 ? "has-records" : "",
					]
						.filter(Boolean)
						.join(" "),
					attr: {
						type: "button",
						title: count > 0 ? `${strings.yearFormat(y)} · ${strings.recordCount(count)}` : strings.yearFormat(y),
					},
				});
				cellBtn.createSpan({ cls: "card-cal-picker-label", text: String(y) });
				const indicator = cellBtn.createDiv({ cls: "card-cal-dots" });
				if (count > 0) {
					indicator.createSpan({ cls: "card-cal-dot" });
				}
				cellBtn.addEventListener("click", () => {
					this.calYear = y;
					this.calMode = "months";
					this.render();
				});
			}

			const footerBtn = cal.createEl("button", {
				cls: "card-cal-footer",
				text: strings.backToCalendar,
				attr: { type: "button" },
			});
			footerBtn.addEventListener("click", () => {
				this.calMode = "days";
				this.render();
			});
			return;
		}

		// ---- MODE: DAYS GRID (default) ----
		const grid = cal.createDiv({ cls: "card-cal-grid" });
		for (const wd of strings.weekdays) {
			grid.createDiv({ cls: "card-cal-wd", text: wd });
		}

		const cells = buildMonthGrid(this.calYear, this.calMonth);
		let activeDaysInMonth = 0;
		let totalInMonth = 0;

		for (const cell of cells) {
			const count = dateCounts.get(cell.dateISO) ?? 0;
			if (cell.inCurrentMonth && count > 0) {
				activeDaysInMonth += 1;
				totalInMonth += count;
			}
			const isSelected = this.selectedDay === cell.dateISO;
			const isToday = cell.dateISO === todayISO;

			const btn = grid.createEl("button", {
				cls: [
					"card-cal-cell",
					!cell.inCurrentMonth ? "is-outside" : "",
					isToday ? "is-today" : "",
					isSelected ? "is-selected" : "",
					count > 0 ? "has-records" : "",
				]
					.filter(Boolean)
					.join(" "),
				attr: {
					type: "button",
					title: count > 0 ? `${cell.dateISO} · ${strings.recordCount(count)}` : cell.dateISO,
				},
			});
			btn.createSpan({ cls: "card-cal-day", text: String(cell.day) });

			// Single clean dot whenever the day has records (hover shows exact count)
			const indicator = btn.createDiv({ cls: "card-cal-dots" });
			if (count > 0) {
				indicator.createSpan({ cls: "card-cal-dot" });
			}

			btn.addEventListener("click", () => {
				this.selectedMonth = "";
				this.onThisDayAnchor = "";
				if (isSelected) {
					this.selectedDay = "";
				} else {
					this.selectedDay = cell.dateISO;
					if (!cell.inCurrentMonth) {
						const parts = cell.dateISO.split("-");
						this.calYear = Number(parts[0]) || this.calYear;
						this.calMonth = Number(parts[1]) || this.calMonth;
					}
				}
				this.render();
			});
		}

		// Clickable monthly summary footer (click to filter whole displayed month)
		const footerBtn = cal.createEl("button", {
			cls: `card-cal-footer ${isMonthActive ? "is-active" : ""}`,
			text: strings.monthSummary(activeDaysInMonth, totalInMonth),
			attr: { type: "button", title: strings.monthFilterHint },
		});
		footerBtn.addEventListener("click", () => {
			this.selectedDay = "";
			this.onThisDayAnchor = "";
			this.selectedMonth = isMonthActive ? "" : displayedMonthKey;
			this.render();
		});
	}

	// =========================================================================
	// TAB 2: TODOS (Attribute-Driven Task Tracking + Reference Materials)
	// =========================================================================

	private getTodoStatusLabel(status: TodoStatus): string {
		const strings = t();
		if (status === "todo") return strings.todoStatusTodo;
		if (status === "doing") return strings.todoStatusDoing;
		if (status === "done") return strings.todoStatusDone;
		return strings.todoStatusDropped;
	}

	private getProjectStatusLabel(status: ProjectStatus): string {
		const strings = t();
		if (status === "idea") return strings.projectStatusIdea;
		if (status === "doing") return strings.projectStatusDoing;
		if (status === "done") return strings.projectStatusDone;
		return strings.projectStatusDropped;
	}

	private applyTodoStatusChange(rec: RecordEntry, nextStatus: TodoStatus): void {
		if (rec.todoStatus === nextStatus) return;
		const todayISO = formatDateISO(new Date());
		const patch: Partial<RecordEntry> = { todoStatus: nextStatus };
		if (nextStatus === "doing" && !rec.startDate) patch.startDate = todayISO;
		if (nextStatus === "done") patch.doneDate = todayISO;
		else if (rec.doneDate) patch.doneDate = "";
		this.host.store.patchEntry(rec.path, patch);
		void this.host.manager.setTodoStatus(rec.file, nextStatus, rec);
	}

	private openTodoStatusMenu(ev: MouseEvent, rec: RecordEntry): void {
		const menu = new Menu();
		const statuses: TodoStatus[] = ["todo", "doing", "done", "dropped"];
		for (const st of statuses) {
			menu.addItem((item) => {
				item
					.setTitle(this.getTodoStatusLabel(st))
					.setChecked(rec.todoStatus === st)
					.onClick(() => {
						this.applyTodoStatusChange(rec, st);
					});
			});
		}
		menu.showAtMouseEvent(ev);
	}

	private collectAvailableYears(entries: RecordEntry[]): number[] {
		const set = new Set<number>([new Date().getFullYear()]);
		for (const e of entries) {
			for (const d of [e.date, e.startDate, e.dueDate, e.doneDate]) {
				if (d && d.length >= 4) {
					const y = Number(d.slice(0, 4));
					if (y >= 1970 && y <= 2100) set.add(y);
				}
			}
		}
		return Array.from(set).sort((a, b) => b - a);
	}

	private getTodoCalendarSpan(rec: RecordEntry): { start: string; end: string; isMultiDay: boolean } {
		if (rec.todoStatus === "done") {
			const end = rec.doneDate || rec.dueDate || rec.startDate || rec.date;
			const start = rec.startDate && end && rec.startDate < end ? rec.startDate : end;
			return { start, end, isMultiDay: Boolean(start && end && start < end) };
		}
		if (rec.startDate && rec.dueDate && rec.startDate < rec.dueDate) {
			return { start: rec.startDate, end: rec.dueDate, isMultiDay: true };
		}
		const single = rec.dueDate || rec.startDate || rec.date;
		return { start: single, end: single, isMultiDay: false };
	}

	private shiftISODate(iso: string, deltaDays: number): string {
		const parts = iso.split("-").map(Number);
		if (parts.length !== 3) return iso;
		const dt = new Date(parts[0], parts[1] - 1, parts[2] + deltaDays);
		return formatDateISO(dt);
	}

	private diffISODays(fromISO: string, toISO: string): number {
		const a = new Date(`${fromISO}T00:00:00`).getTime();
		const b = new Date(`${toISO}T00:00:00`).getTime();
		return Math.round((b - a) / 86400000);
	}

	private moveTodoToCalendarDate(rec: RecordEntry, targetDateISO: string): void {
		const span = this.getTodoCalendarSpan(rec);
		if (span.isMultiDay) {
			const delta = this.diffISODays(span.start, targetDateISO);
			if (delta === 0) return;
			const nextStart = this.shiftISODate(span.start, delta);
			const nextEnd = this.shiftISODate(span.end, delta);
			if (rec.todoStatus === "done") {
				this.host.store.patchEntry(rec.path, { startDate: nextStart, doneDate: nextEnd });
				void this.host.manager.updateFrontmatter(rec.file, (fm) => {
					fm.start_date = nextStart;
					fm.done_date = nextEnd;
				});
			} else {
				this.host.store.patchEntry(rec.path, { startDate: nextStart, dueDate: nextEnd });
				void this.host.manager.updateFrontmatter(rec.file, (fm) => {
					fm.start_date = nextStart;
					fm.due_date = nextEnd;
				});
			}
			return;
		}

		if (span.start === targetDateISO) return;
		if (rec.todoStatus === "done") {
			this.host.store.patchEntry(rec.path, { doneDate: targetDateISO });
			void this.host.manager.updateFrontmatter(rec.file, (fm) => {
				fm.done_date = targetDateISO;
			});
		} else if (rec.dueDate || !rec.startDate) {
			this.host.store.patchEntry(rec.path, { dueDate: targetDateISO });
			void this.host.manager.updateFrontmatter(rec.file, (fm) => {
				fm.due_date = targetDateISO;
			});
		} else {
			this.host.store.patchEntry(rec.path, { startDate: targetDateISO });
			void this.host.manager.updateFrontmatter(rec.file, (fm) => {
				fm.start_date = targetDateISO;
			});
		}
	}

	private renderTodoCalendarChart(
		parent: HTMLElement,
		opts: {
			todos: RecordEntry[];
			calYear: number;
			calMonth: number;
			isMonthFiltered: boolean;
			collapsed: boolean;
			onToggleCollapse: () => void;
			onPrevMonth: () => void;
			onNextMonth: () => void;
			onToday: () => void;
			onToggleMonthFilter: () => void;
			onAddTodoForDate: (dateISO: string) => void;
		}
	): void {
		const strings = t();
		const todayISO = formatDateISO(new Date());
		const monthStart = `${opts.calYear}-${pad2(opts.calMonth)}-01`;
		const monthEnd = `${opts.calYear}-${pad2(opts.calMonth)}-31`;

		// Separate single-day todos and multi-day spanning todos
		const singleByDate = new Map<string, RecordEntry[]>();
		const multiDayTodos: Array<{ rec: RecordEntry; start: string; end: string }> = [];

		let monthTotal = 0;
		let monthDone = 0;
		let monthDoing = 0;
		let monthTodo = 0;
		let monthDropped = 0;

		for (const rec of opts.todos) {
			const span = this.getTodoCalendarSpan(rec);
			if (!span.start) continue;

			if (span.isMultiDay) {
				multiDayTodos.push({ rec, start: span.start, end: span.end });
			} else {
				const list = singleByDate.get(span.start);
				if (list) list.push(rec);
				else singleByDate.set(span.start, [rec]);
			}

			if (span.start <= monthEnd && span.end >= monthStart) {
				monthTotal += 1;
				if (rec.todoStatus === "done") monthDone += 1;
				else if (rec.todoStatus === "doing") monthDoing += 1;
				else if (rec.todoStatus === "dropped") monthDropped += 1;
				else monthTodo += 1;
			}
		}

		const card = parent.createDiv({
			cls: `card-time-chart card-todo-cal-card ${opts.collapsed ? "is-collapsed" : ""}`,
		});

		// Header row: Month title + Nav + Monthly Stats + Filter toggle + Collapse button
		const head = card.createDiv({ cls: "card-chart-head card-todo-cal-head" });

		const titleCluster = head.createDiv({ cls: "card-todo-cal-title-cluster" });
		const calIco = titleCluster.createSpan({ cls: "card-inline-ico" });
		setIcon(calIco, "calendar-days");
		titleCluster.createSpan({
			cls: "card-todo-cal-month-title",
			text: strings.monthFormat(opts.calYear, opts.calMonth),
		});

		if (!opts.collapsed) {
			const navControls = titleCluster.createDiv({ cls: "card-cal-controls" });
			const prevBtn = navControls.createEl("button", {
				cls: "card-cal-nav-btn",
				attr: { type: "button" },
			});
			setIcon(prevBtn, "chevron-left");
			prevBtn.addEventListener("click", opts.onPrevMonth);

			const todayBtn = navControls.createEl("button", {
				cls: "card-cal-today-btn",
				text: strings.today,
				attr: { type: "button" },
			});
			todayBtn.addEventListener("click", opts.onToday);

			const nextBtn = navControls.createEl("button", {
				cls: "card-cal-nav-btn",
				attr: { type: "button" },
			});
			setIcon(nextBtn, "chevron-right");
			nextBtn.addEventListener("click", opts.onNextMonth);
		}

		// Inline monthly stats
		const donePct = monthTotal > 0 ? Math.round((monthDone / monthTotal) * 100) : 0;
		const rightMeta = head.createDiv({ cls: "card-chart-meta" });

		const statsStrip = rightMeta.createDiv({ cls: "card-todo-cal-stats" });
		const addStat = (cls: string, label: string, count: number, extra?: string) => {
			const item = statsStrip.createSpan({ cls: "card-todo-cal-stat-item" });
			item.createSpan({ cls: `card-status-dot ${cls}` });
			item.createSpan({
				text: extra ? `${label} ${count} (${extra})` : `${label} ${count}`,
			});
		};
		addStat("is-status-done", strings.todoStatusDone, monthDone, `${donePct}%`);
		if (monthDoing > 0) addStat("is-status-doing", strings.todoStatusDoing, monthDoing);
		addStat("is-status-todo", strings.todoStatusTodo, monthTodo);
		if (monthDropped > 0) addStat("is-status-dropped", strings.todoStatusDropped, monthDropped);

		const filterMonthBtn = rightMeta.createEl("button", {
			cls: `card-filter-pill ${opts.isMonthFiltered ? "is-active" : ""}`,
			text: strings.todoCalFilterMonth,
			attr: { type: "button" },
		});
		filterMonthBtn.addEventListener("click", opts.onToggleMonthFilter);

		const foldBtn = rightMeta.createEl("button", {
			cls: "card-cal-nav-btn",
			attr: {
				type: "button",
				title: opts.collapsed ? strings.chartExpandHint : strings.chartCollapseHint,
				"aria-label": opts.collapsed ? strings.chartExpandHint : strings.chartCollapseHint,
			},
		});
		setIcon(foldBtn, opts.collapsed ? "chevron-down" : "chevron-up");
		foldBtn.addEventListener("click", opts.onToggleCollapse);

		if (opts.collapsed) return;

		// Full 7-column Week-Row Schedule Calendar Grid (supports multi-day spanning bars + single-day items)
		const scrollWrap = card.createDiv({ cls: "card-todo-cal-scroll" });
		const calendarBox = scrollWrap.createDiv({ cls: "card-todo-cal-box" });

		const wdRow = calendarBox.createDiv({ cls: "card-todo-cal-weekdays" });
		for (const wd of strings.todoCalWeekdays) {
			wdRow.createDiv({ cls: "card-todo-cal-wd", text: wd });
		}

		const cells = buildMonthGrid(opts.calYear, opts.calMonth);
		for (let w = 0; w < cells.length; w += 7) {
			const weekCells = cells.slice(w, w + 7);
			if (weekCells.length < 7) break;
			const weekStart = weekCells[0].dateISO;
			const weekEnd = weekCells[6].dateISO;

			const weekEl = calendarBox.createDiv({ cls: "card-todo-cal-week" });

			// Background 7-column layer (full-height cell tinting, dividers & drag-over highlight)
			const bgColsEl = weekEl.createDiv({ cls: "card-todo-cal-week-cols" });
			const bgColEls: HTMLElement[] = [];
			for (const cell of weekCells) {
				const isToday = cell.dateISO === todayISO;
				const colBg = bgColsEl.createDiv({
					cls: [
						"card-todo-cal-week-col-bg",
						!cell.inCurrentMonth ? "is-outside" : "",
						isToday ? "is-today" : "",
					]
						.filter(Boolean)
						.join(" "),
				});
				bgColEls.push(colBg);
			}

			const wireDropTarget = (el: HTMLElement, colIdx: number, dateISO: string) => {
				el.addEventListener("dragover", (ev) => {
					if (!this.draggingTodoPath) return;
					ev.preventDefault();
					if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
					bgColEls[colIdx]?.addClass("is-drag-over");
				});
				el.addEventListener("dragleave", (ev) => {
					const related = ev.relatedTarget as Node | null;
					if (!related || !el.contains(related)) {
						bgColEls[colIdx]?.removeClass("is-drag-over");
					}
				});
				el.addEventListener("drop", (ev) => {
					ev.preventDefault();
					for (const b of bgColEls) b.removeClass("is-drag-over");
					const path = this.draggingTodoPath || ev.dataTransfer?.getData("text/plain") || "";
					this.draggingTodoPath = null;
					if (!path) return;
					const rec = this.host.store.getEntry(path);
					if (rec) {
						this.moveTodoToCalendarDate(rec, dateISO);
					}
				});
			};

			// Layer 1: Day numbers + hover "+" buttons
			const headsRow = weekEl.createDiv({ cls: "card-todo-cal-week-heads" });
			weekCells.forEach((cell, colIdx) => {
				const isToday = cell.dateISO === todayISO;
				const headCell = headsRow.createDiv({
					cls: [
						"card-todo-cal-head-cell",
						!cell.inCurrentMonth ? "is-outside" : "",
						isToday ? "is-today" : "",
					]
						.filter(Boolean)
						.join(" "),
				});
				headCell.createSpan({ cls: "card-todo-cal-day-num", text: String(cell.day) });
				const addBtn = headCell.createEl("button", {
					cls: "card-todo-cal-add-btn",
					attr: {
						type: "button",
						title: `${strings.newProjectTodoBtn} · ${cell.dateISO}`,
						"aria-label": `${strings.newProjectTodoBtn} · ${cell.dateISO}`,
					},
				});
				setIcon(addBtn, "plus");
				addBtn.addEventListener("click", (ev) => {
					ev.stopPropagation();
					opts.onAddTodoForDate(cell.dateISO);
				});
				headCell.addEventListener("click", (ev) => {
					const target = ev.target as HTMLElement | null;
					if (target && target.closest("button")) return;
					opts.onAddTodoForDate(cell.dateISO);
				});
				wireDropTarget(headCell, colIdx, cell.dateISO);
			});

			// Layer 2: Multi-day spanning bars overlapping this week (greedy lane packing)
			const weekSpans = multiDayTodos
				.filter((s) => s.start <= weekEnd && s.end >= weekStart)
				.map((s) => {
					const clippedStart = s.start < weekStart ? weekStart : s.start;
					const clippedEnd = s.end > weekEnd ? weekEnd : s.end;
					const colStart = Math.max(0, weekCells.findIndex((c) => c.dateISO === clippedStart));
					const colEndIdx = weekCells.findIndex((c) => c.dateISO === clippedEnd);
					const colEnd = colEndIdx >= 0 ? colEndIdx : 6;
					return {
						rec: s.rec,
						start: s.start,
						end: s.end,
						colStart,
						colEnd,
						contLeft: s.start < weekStart,
						contRight: s.end > weekEnd,
					};
				})
				.sort((a, b) => {
					if (a.colStart !== b.colStart) return a.colStart - b.colStart;
					return b.colEnd - b.colStart - (a.colEnd - a.colStart);
				});

			if (weekSpans.length > 0) {
				const laneEnds: number[] = [];
				const spansGrid = weekEl.createDiv({ cls: "card-todo-cal-week-spans" });

				for (const sp of weekSpans) {
					let lane = laneEnds.findIndex((endCol) => endCol < sp.colStart);
					if (lane === -1) {
						lane = laneEnds.length;
						laneEnds.push(sp.colEnd);
					} else {
						laneEnds[lane] = sp.colEnd;
					}

					const st = sp.rec.todoStatus ?? "todo";
					const titleText = sp.rec.displayTitle || sp.rec.bodyFirstLine || sp.rec.basename;
					const bar = spansGrid.createDiv({
						cls: [
							"card-todo-span-bar",
							`is-status-${st}`,
							sp.contLeft ? "is-cont-left" : "",
							sp.contRight ? "is-cont-right" : "",
						]
							.filter(Boolean)
							.join(" "),
						attr: {
							draggable: "true",
							title: `${titleText} (${sp.start} → ${sp.end})`,
						},
					});
					bar.setCssProps({
						"--card-span-start": String(sp.colStart + 1),
						"--card-span-end": String(sp.colEnd + 2),
						"--card-span-row": String(lane + 1),
					});

					bar.addEventListener("dragstart", (ev) => {
						this.draggingTodoPath = sp.rec.path;
						bar.addClass("is-dragging");
						if (ev.dataTransfer) {
							ev.dataTransfer.effectAllowed = "move";
							ev.dataTransfer.setData("text/plain", sp.rec.path);
						}
					});
					bar.addEventListener("dragend", () => {
						this.draggingTodoPath = null;
						bar.removeClass("is-dragging");
						for (const b of bgColEls) b.removeClass("is-drag-over");
					});

					const textBtn = bar.createEl("button", {
						cls: "card-todo-cal-item-text card-todo-span-text",
						text: titleText,
						attr: { type: "button" },
					});
					textBtn.addEventListener("click", (ev) => {
						ev.stopPropagation();
						void openFileSafely(this.app, sp.rec.file);
					});

					const badgeBtn = bar.createEl("button", {
						cls: `card-todo-cal-status-ico is-status-${st}`,
						attr: { type: "button", title: this.getTodoStatusLabel(st) },
					});
					const iconName =
						st === "done"
							? "check-circle-2"
							: st === "doing"
								? "clock"
								: st === "dropped"
									? "x-circle"
									: "circle";
					setIcon(badgeBtn, iconName);
					badgeBtn.addEventListener("click", (ev) => {
						ev.stopPropagation();
						this.openTodoStatusMenu(ev, sp.rec);
					});
				}
			}

			// Layer 3: Single-day todos per column
			const daysRow = weekEl.createDiv({ cls: "card-todo-cal-week-days" });
			weekCells.forEach((cell, colIdx) => {
				const items = singleByDate.get(cell.dateISO) ?? [];
				const dayCol = daysRow.createDiv({ cls: "card-todo-cal-day-col" });

				dayCol.addEventListener("click", (ev) => {
					const target = ev.target as HTMLElement | null;
					if (target && target.closest(".card-todo-cal-item, button")) return;
					opts.onAddTodoForDate(cell.dateISO);
				});
				wireDropTarget(dayCol, colIdx, cell.dateISO);

				if (items.length > 0) {
					const listEl = dayCol.createDiv({ cls: "card-todo-cal-items" });
					for (const rec of items) {
						const st = rec.todoStatus ?? "todo";
						const row = listEl.createDiv({
							cls: `card-todo-cal-item is-status-${st}`,
							attr: { draggable: "true" },
						});
						row.addEventListener("dragstart", (ev) => {
							this.draggingTodoPath = rec.path;
							row.addClass("is-dragging");
							if (ev.dataTransfer) {
								ev.dataTransfer.effectAllowed = "move";
								ev.dataTransfer.setData("text/plain", rec.path);
							}
						});
						row.addEventListener("dragend", () => {
							this.draggingTodoPath = null;
							row.removeClass("is-dragging");
							for (const b of bgColEls) b.removeClass("is-drag-over");
						});

						const titleText = rec.displayTitle || rec.bodyFirstLine || rec.basename;
						const textBtn = row.createEl("button", {
							cls: "card-todo-cal-item-text",
							text: titleText,
							attr: { type: "button", title: titleText },
						});
						textBtn.addEventListener("click", (ev) => {
							ev.stopPropagation();
							void openFileSafely(this.app, rec.file);
						});

						const badgeBtn = row.createEl("button", {
							cls: `card-todo-cal-status-ico is-status-${st}`,
							attr: { type: "button", title: this.getTodoStatusLabel(st) },
						});
						const iconName =
							st === "done"
								? "check-circle-2"
								: st === "doing"
									? "clock"
									: st === "dropped"
										? "x-circle"
										: "circle";
						setIcon(badgeBtn, iconName);
						badgeBtn.addEventListener("click", (ev) => {
							ev.stopPropagation();
							this.openTodoStatusMenu(ev, rec);
						});
					}
				}
			});
		}
	}

	private renderTodosTab(root: HTMLElement): void {
		const strings = t();
		const allTodos = this.host.store.getTodos();
		const allProjects = this.host.store.getProjects();
		const q = this.todoSearchQuery.trim().toLowerCase();
		const selectedProjStat =
			this.todoProjectFilter && this.todoProjectFilter !== "__none__"
				? allProjects.find((p) => p.path === this.todoProjectFilter)
				: null;

		// Entries pool for the calendar (respects project & search, spans all statuses so monthly schedule is complete)
		const todosForCalendar = allTodos.filter((rec) => {
			if (this.todoProjectFilter === "__none__") {
				if (rec.project) return false;
			} else if (selectedProjStat) {
				const dest = rec.project
					? this.app.metadataCache.getFirstLinkpathDest(rec.project, rec.path)
					: null;
				const match =
					rec.project === selectedProjStat.entry.basename ||
					dest?.path === selectedProjStat.path;
				if (!match) return false;
			}
			if (q) {
				const haystack = [
					rec.displayTitle ?? "",
					rec.basename,
					rec.bodyPreview,
					rec.tags.join(" "),
					rec.people.join(" "),
					rec.project,
				]
					.join(" ")
					.toLowerCase();
				if (!haystack.includes(q)) return false;
			}
			return true;
		});

		const isMonthFiltered =
			this.todoYearFilter === this.todoCalYear && this.todoMonthFilter === this.todoCalMonth;

		const statusOptions: Array<{ id: "active" | "all" | TodoStatus; label: string }> = [
			{ id: "active", label: strings.todoFilterActive },
			{ id: "all", label: strings.all },
			{ id: "doing", label: strings.todoStatusDoing },
			{ id: "todo", label: strings.todoStatusTodo },
			{ id: "done", label: strings.todoStatusDone },
			{ id: "dropped", label: strings.todoStatusDropped },
		];

		const calendarOpts = {
			todos: todosForCalendar,
			calYear: this.todoCalYear,
			calMonth: this.todoCalMonth,
			isMonthFiltered,
			collapsed: this.todoChartCollapsed,
			onToggleCollapse: () => {
				this.todoChartCollapsed = !this.todoChartCollapsed;
				this.render();
			},
			onPrevMonth: () => {
				if (this.todoCalMonth === 1) {
					this.todoCalMonth = 12;
					this.todoCalYear -= 1;
				} else {
					this.todoCalMonth -= 1;
				}
				if (this.todoYearFilter !== null && this.todoMonthFilter !== null) {
					this.todoYearFilter = this.todoCalYear;
					this.todoMonthFilter = this.todoCalMonth;
				}
				this.render();
			},
			onNextMonth: () => {
				if (this.todoCalMonth === 12) {
					this.todoCalMonth = 1;
					this.todoCalYear += 1;
				} else {
					this.todoCalMonth += 1;
				}
				if (this.todoYearFilter !== null && this.todoMonthFilter !== null) {
					this.todoYearFilter = this.todoCalYear;
					this.todoMonthFilter = this.todoCalMonth;
				}
				this.render();
			},
			onToday: () => {
				const now = new Date();
				this.todoCalYear = now.getFullYear();
				this.todoCalMonth = now.getMonth() + 1;
				if (this.todoYearFilter !== null && this.todoMonthFilter !== null) {
					this.todoYearFilter = this.todoCalYear;
					this.todoMonthFilter = this.todoCalMonth;
				}
				this.render();
			},
			onToggleMonthFilter: () => {
				if (isMonthFiltered) {
					this.todoYearFilter = null;
					this.todoMonthFilter = null;
				} else {
					this.todoYearFilter = this.todoCalYear;
					this.todoMonthFilter = this.todoCalMonth;
					if (this.todoStatusFilter === "active") this.todoStatusFilter = "all";
				}
				this.render();
			},
			onAddTodoForDate: (dateISO: string) => {
				const newOpts: NewRecordOptions = {
					date: dateISO,
					dueDate: dateISO,
					todoStatus: "todo",
				};
				if (selectedProjStat) {
					newOpts.project = selectedProjStat.entry.basename;
				}
				void this.host.manager.createNewRecord(newOpts);
			},
		};

		if (Platform.isMobile) {
			// Things 3-style single-row compact bar on mobile
			const mobileBar = root.createDiv({ cls: "card-m-toolbar" });
			const stStrip = mobileBar.createDiv({ cls: "card-m-hstrip" });
			for (const opt of statusOptions) {
				const btn = stStrip.createEl("button", {
					cls: `card-filter-pill ${this.todoStatusFilter === opt.id ? "is-active" : ""}`,
					text: opt.label,
					attr: { type: "button" },
				});
				btn.addEventListener("click", () => {
					this.todoStatusFilter = opt.id;
					this.render();
				});
			}

			const iconTools = mobileBar.createDiv({ cls: "card-m-tool-icons" });
			const calBtn = iconTools.createEl("button", {
				cls: `card-m-icon-btn ${!this.todoChartCollapsed || isMonthFiltered ? "is-active" : ""}`,
				attr: { type: "button", "aria-label": strings.todoCalTitle, title: strings.todoCalTitle },
			});
			setIcon(calBtn, "calendar-days");
			calBtn.addEventListener("click", () => {
				this.todoChartCollapsed = !this.todoChartCollapsed;
				this.render();
			});

			const hasExtraFilter = Boolean(this.todoProjectFilter || q);
			const searchBtn = iconTools.createEl("button", {
				cls: `card-m-icon-btn ${this.mobileTodoFilterOpen || hasExtraFilter ? "is-active" : ""}`,
				attr: { type: "button", "aria-label": strings.todoSearchPlaceholder },
			});
			setIcon(searchBtn, "search");
			searchBtn.addEventListener("click", () => {
				this.mobileTodoFilterOpen = !this.mobileTodoFilterOpen;
				this.render();
			});

			if (this.mobileTodoFilterOpen || hasExtraFilter) {
				const drawer = root.createDiv({ cls: "card-m-drawer" });
				const searchIn = drawer.createEl("input", {
					cls: "card-search-input",
					attr: {
						type: "text",
						placeholder: strings.todoSearchPlaceholder,
						value: this.todoSearchQuery,
						"data-card-search": "todos",
					},
				});
				searchIn.addEventListener("input", () => {
					this.todoSearchQuery = searchIn.value;
					this.render();
				});

				const rowSub = drawer.createDiv({ cls: "card-m-drawer-row" });
				const projSel = rowSub.createEl("select", { cls: "card-select" });
				const allProjOpt = projSel.createEl("option", { value: "", text: strings.allProjects });
				if (this.todoProjectFilter === "") allProjOpt.selected = true;
				const noneProjOpt = projSel.createEl("option", {
					value: "__none__",
					text: strings.unassignedProject,
				});
				if (this.todoProjectFilter === "__none__") noneProjOpt.selected = true;
				for (const p of allProjects) {
					const opt = projSel.createEl("option", {
						value: p.path,
						text: p.highlight ? `★ ${p.name}` : p.name,
					});
					if (this.todoProjectFilter === p.path) opt.selected = true;
				}
				projSel.addEventListener("change", () => {
					this.todoProjectFilter = projSel.value;
					this.render();
				});

				if (this.todoStatusFilter !== "active" || this.todoProjectFilter || this.todoYearFilter !== null || q) {
					const clearBtn = rowSub.createEl("button", {
						cls: "card-mini-btn card-summary-clear",
						text: strings.clearFilters,
						attr: { type: "button" },
					});
					clearBtn.addEventListener("click", () => {
						this.todoStatusFilter = "active";
						this.todoProjectFilter = "";
						this.todoYearFilter = null;
						this.todoMonthFilter = null;
						this.todoSearchQuery = "";
						this.mobileTodoFilterOpen = false;
						this.render();
					});
				}
			}

			if (!this.todoChartCollapsed) {
				this.renderTodoCalendarChart(root, calendarOpts);
			}
		} else {
			// Desktop: full collapsible Monthly Todo Schedule Calendar + single-row filter bar
			this.renderTodoCalendarChart(root, calendarOpts);

			const filterBar = root.createDiv({ cls: "card-filter-panel" });

			const row1 = filterBar.createDiv({ cls: "card-filter-row" });
			const stGroup = row1.createDiv({ cls: "card-pill-group" });
			for (const opt of statusOptions) {
				const btn = stGroup.createEl("button", {
					cls: `card-filter-pill ${this.todoStatusFilter === opt.id ? "is-active" : ""}`,
					text: opt.label,
					attr: { type: "button" },
				});
				btn.addEventListener("click", () => {
					this.todoStatusFilter = opt.id;
					this.render();
				});
			}

			const projSel = row1.createEl("select", { cls: "card-select" });
			const allProjOpt = projSel.createEl("option", { value: "", text: strings.allProjects });
			if (this.todoProjectFilter === "") allProjOpt.selected = true;
			const noneProjOpt = projSel.createEl("option", {
				value: "__none__",
				text: strings.unassignedProject,
			});
			if (this.todoProjectFilter === "__none__") noneProjOpt.selected = true;
			for (const p of allProjects) {
				const opt = projSel.createEl("option", {
					value: p.path,
					text: p.highlight ? `★ ${p.name}` : p.name,
				});
				if (this.todoProjectFilter === p.path) opt.selected = true;
			}
			projSel.addEventListener("change", () => {
				this.todoProjectFilter = projSel.value;
				this.render();
			});

			const searchWrap = row1.createDiv({ cls: "card-search-wrap" });
			const searchIn = searchWrap.createEl("input", {
				cls: "card-search-input",
				attr: {
					type: "text",
					placeholder: strings.todoSearchPlaceholder,
					value: this.todoSearchQuery,
					"data-card-search": "todos",
				},
			});
			searchIn.addEventListener("input", () => {
				this.todoSearchQuery = searchIn.value;
				this.render();
			});

			const hasFilters = Boolean(
				this.todoStatusFilter !== "active" ||
					this.todoProjectFilter ||
					this.todoYearFilter !== null ||
					q
			);
			if (hasFilters) {
				const clearBtn = row1.createEl("button", {
					cls: "card-mini-btn card-summary-clear",
					text: strings.clearFilters,
					attr: { type: "button" },
				});
				clearBtn.addEventListener("click", () => {
					this.todoStatusFilter = "active";
					this.todoProjectFilter = "";
					this.todoYearFilter = null;
					this.todoMonthFilter = null;
					this.todoSearchQuery = "";
					this.render();
				});
			}
		}

		// Filter todos: when search query is typed, search across ALL statuses so historical reference materials are always findable
		const filtered = todosForCalendar.filter((rec) => {
			if (!q) {
				if (this.todoStatusFilter === "active") {
					if (rec.todoStatus !== "todo" && rec.todoStatus !== "doing") return false;
				} else if (this.todoStatusFilter !== "all") {
					if (rec.todoStatus !== this.todoStatusFilter) return false;
				}
			}

			if (!this.host.store.matchesTimeScope(rec, this.todoYearFilter, this.todoMonthFilter)) {
				return false;
			}
			return true;
		});

		if (filtered.length === 0) {
			this.renderEmptyState(root, strings.noTodosYet, strings.noTodosHint);
			return;
		}

		// Group by status in priority order
		const groups: TodoStatus[] = ["doing", "todo", "done", "dropped"];
		const stream = root.createDiv({ cls: "card-stream" });
		for (const st of groups) {
			const list = filtered.filter((r) => r.todoStatus === st);
			if (list.length === 0) continue;
			const section = stream.createDiv({ cls: "card-day-group" });
			const head = section.createDiv({ cls: "card-day-heading" });
			head.createSpan({ cls: `card-status-dot is-status-${st}` });
			head.createSpan({ text: this.getTodoStatusLabel(st) });
			head.createSpan({ cls: "card-pill-count", text: String(list.length) });

			const cards = section.createDiv({ cls: "card-day-cards" });
			for (const rec of list) {
				this.renderTodoCard(cards, rec, allProjects, true);
			}
		}
	}

	private renderTodoCard(
		parent: HTMLElement,
		rec: RecordEntry,
		allProjects: ProjectStat[],
		showProjectPill: boolean
	): void {
		const strings = t();
		const status = rec.todoStatus ?? "todo";
		const todayISO = formatDateISO(new Date());
		const titleText = rec.displayTitle || rec.bodyFirstLine || rec.basename;
		const hasMaterials = Boolean(rec.bodyPreview.trim() || rec.images.length > 0);

		// Things 3-style title-first card on mobile (clean, scannable, no chip overload)
		if (Platform.isMobile) {
			const card = parent.createDiv({ cls: `card-item card-todo-item card-m-todo-card is-status-${status}` });
			const topRow = card.createDiv({ cls: "card-m-todo-top" });

			const checkBtn = topRow.createEl("button", {
				cls: `card-todo-check ${status === "done" ? "is-done" : ""}`,
				attr: {
					type: "button",
					title: status === "done" ? strings.todoStatusTodo : strings.todoStatusDone,
				},
			});
			setIcon(checkBtn, status === "done" ? "check-circle-2" : "circle");
			checkBtn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				this.applyTodoStatusChange(rec, status === "done" ? "todo" : "done");
			});

			const mainCol = topRow.createDiv({ cls: "card-m-todo-main" });
			mainCol.addEventListener("click", () => {
				void openFileSafely(this.app, rec.file);
			});

			mainCol.createDiv({
				cls: `card-item-title card-m-todo-title ${status === "done" || status === "dropped" ? "is-muted-title" : ""}`,
				text: titleText,
			});

			if (rec.bodyPreview && rec.bodyPreview !== titleText) {
				mainCol.createDiv({ cls: "card-item-body card-todo-body-preview", text: rec.bodyPreview });
			}

			// Quiet metadata row underneath title
			const subMeta = mainCol.createDiv({ cls: "card-m-todo-sub" });
			const statusBtn = subMeta.createEl("button", {
				cls: `card-status-pill is-status-${status} is-active`,
				text: this.getTodoStatusLabel(status),
				attr: { type: "button" },
			});
			statusBtn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				this.openTodoStatusMenu(ev, rec);
			});

			if (showProjectPill && rec.project) {
				const linkedProj = allProjects.find(
					(p) => p.entry.basename === rec.project || p.name === rec.project
				);
				const projBtn = subMeta.createEl("button", {
					cls: "card-card-project",
					attr: { type: "button" },
				});
				const pIco = projBtn.createSpan({ cls: "card-inline-ico" });
				setIcon(pIco, "folder-kanban");
				projBtn.createSpan({ text: linkedProj?.name ?? rec.project });
				projBtn.addEventListener("click", (ev) => {
					ev.stopPropagation();
					this.jumpTo({
						tab: "projects",
						projectPath: linkedProj?.path,
						projectName: rec.project,
					});
				});
			}

			if (rec.dueDate) {
				const dueInfo = this.formatCalmDueLabel(rec.dueDate, todayISO, status);
				subMeta.createSpan({
					cls: `card-todo-date-chip ${dueInfo.isPast ? "is-past" : dueInfo.isSoon ? "is-soon" : ""}`,
					text: dueInfo.text,
				});
			} else if (rec.doneDate) {
				subMeta.createSpan({
					cls: "card-todo-date-chip is-done",
					text: `${strings.doneDateLabel} ${rec.doneDate}`,
				});
			} else if (rec.startDate) {
				subMeta.createSpan({
					cls: "card-todo-date-chip",
					text: `${strings.startDateLabel} ${rec.startDate}`,
				});
			}

			if (hasMaterials) {
				const matIcon = subMeta.createSpan({
					cls: "card-todo-material-ico",
					attr: { title: strings.hasMaterialsHint },
				});
				setIcon(matIcon, "file-text");
			}

			if (rec.images.length > 0) {
				const gallery = card.createDiv({ cls: "card-item-gallery" });
				for (const imgTarget of rec.images.slice(0, 4)) {
					const srcUrl = this.resolveImageSrc(imgTarget, rec.path);
					if (!srcUrl) continue;
					const thumb = gallery.createEl("img", {
						cls: "card-item-thumb",
						attr: { src: srcUrl, alt: "", loading: "lazy" },
					});
					thumb.addEventListener("click", (ev) => {
						ev.stopPropagation();
						this.openImageLightbox(srcUrl);
					});
				}
			}
			return;
		}

		const card = parent.createDiv({ cls: `card-item card-todo-item is-status-${status}` });

		// Meta row: quick complete check + status badge + dates + project + material indicator
		const meta = card.createDiv({ cls: "card-item-meta" });

		const checkBtn = meta.createEl("button", {
			cls: `card-todo-check ${status === "done" ? "is-done" : ""}`,
			attr: {
				type: "button",
				title: status === "done" ? strings.todoStatusTodo : strings.todoStatusDone,
			},
		});
		setIcon(checkBtn, status === "done" ? "check-circle-2" : "circle");
		checkBtn.addEventListener("click", (ev) => {
			ev.stopPropagation();
			this.applyTodoStatusChange(rec, status === "done" ? "todo" : "done");
		});

		const statusBtn = meta.createEl("button", {
			cls: `card-status-pill is-status-${status} is-active`,
			text: this.getTodoStatusLabel(status),
			attr: { type: "button" },
		});
		statusBtn.addEventListener("click", (ev) => {
			ev.stopPropagation();
			this.openTodoStatusMenu(ev, rec);
		});

		if (showProjectPill && rec.project) {
			const linkedProj = allProjects.find(
				(p) => p.entry.basename === rec.project || p.name === rec.project
			);
			const projBtn = meta.createEl("button", {
				cls: "card-card-project",
				attr: { type: "button" },
			});
			const pIco = projBtn.createSpan({ cls: "card-inline-ico" });
			setIcon(pIco, "folder-kanban");
			projBtn.createSpan({ text: linkedProj?.name ?? rec.project });
			projBtn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				this.jumpTo({
					tab: "projects",
					projectPath: linkedProj?.path,
					projectName: rec.project,
				});
			});
		}

		// Dates (calm, non-anxious due hint)
		if (rec.startDate) {
			meta.createSpan({
				cls: "card-todo-date-chip",
				text: `${strings.startDateLabel} ${rec.startDate}`,
			});
		}
		if (rec.dueDate) {
			const dueInfo = this.formatCalmDueLabel(rec.dueDate, todayISO, status);
			meta.createSpan({
				cls: `card-todo-date-chip ${dueInfo.isPast ? "is-past" : dueInfo.isSoon ? "is-soon" : ""}`,
				text: dueInfo.text,
				attr: { title: `${strings.dueDateLabel} ${rec.dueDate}` },
			});
		}
		if (rec.doneDate) {
			meta.createSpan({
				cls: "card-todo-date-chip is-done",
				text: `${strings.doneDateLabel} ${rec.doneDate}`,
			});
		}

		// Right-side material indicator + relations button
		const actions = meta.createDiv({ cls: "card-item-actions" });
		if (hasMaterials) {
			const matIcon = actions.createSpan({
				cls: "card-todo-material-ico",
				attr: { title: strings.hasMaterialsHint },
			});
			setIcon(matIcon, "file-text");
		}
		const delBtn = actions.createEl("button", {
			cls: "card-item-del-btn",
			attr: { type: "button", title: strings.deleteRecord, "aria-label": strings.deleteRecord },
		});
		setIcon(delBtn, "trash-2");
		delBtn.addEventListener("click", (ev) => {
			ev.stopPropagation();
			void this.deleteRecordFile(rec.file);
		});

		const relBtn = actions.createEl("button", {
			cls: "card-item-rel-btn",
			attr: { type: "button", title: strings.viewRelations, "aria-label": strings.viewRelations },
		});
		setIcon(relBtn, "git-fork");
		relBtn.addEventListener("click", (ev) => {
			ev.stopPropagation();
			this.selectDocForRelations(rec.path, true);
			this.activeTab = "relations";
			this.render();
		});

		// Main clickable body
		const main = card.createDiv({ cls: "card-item-main" });
		main.addEventListener("click", () => {
			void openFileSafely(this.app, rec.file);
		});

		main.createDiv({
			cls: `card-item-title ${status === "done" || status === "dropped" ? "is-muted-title" : ""}`,
			text: titleText,
		});

		if (rec.bodyPreview && rec.bodyPreview !== titleText) {
			main.createDiv({ cls: "card-item-body card-todo-body-preview", text: rec.bodyPreview });
		}

		if (rec.images.length > 0) {
			const gallery = card.createDiv({ cls: "card-item-gallery" });
			for (const imgTarget of rec.images.slice(0, 4)) {
				const srcUrl = this.resolveImageSrc(imgTarget, rec.path);
				if (!srcUrl) continue;
				const thumb = gallery.createEl("img", {
					cls: "card-item-thumb",
					attr: { src: srcUrl, alt: "", loading: "lazy" },
				});
				thumb.addEventListener("click", (ev) => {
					ev.stopPropagation();
					this.openImageLightbox(srcUrl);
				});
			}
		}
	}

	private formatCalmDueLabel(
		dueDate: string,
		todayISO: string,
		status: TodoStatus
	): { text: string; isPast: boolean; isSoon: boolean } {
		const strings = t();
		if (status === "done" || status === "dropped") {
			return { text: `${strings.dueDateLabel} ${dueDate}`, isPast: false, isSoon: false };
		}
		const dueMs = new Date(`${dueDate}T00:00:00`).getTime();
		const todayMs = new Date(`${todayISO}T00:00:00`).getTime();
		const diffDays = Math.round((dueMs - todayMs) / 86400000);
		if (diffDays === 0) return { text: strings.dueToday, isPast: false, isSoon: true };
		if (diffDays === 1) return { text: strings.dueTomorrow, isPast: false, isSoon: true };
		if (diffDays < 0) {
			return { text: strings.overdueDays(Math.abs(diffDays)), isPast: true, isSoon: false };
		}
		return { text: `${strings.dueDateLabel} ${dueDate}`, isPast: false, isSoon: diffDays <= 3 };
	}

	// =========================================================================
	// TAB 3: PROJECTS (Progress, Highlights & Related Docs for Retrospectives)
	// =========================================================================

	private renderProjectGanttChart(
		parent: HTMLElement,
		opts: {
			projects: ProjectStat[];
			years: number[];
			chartYear: number;
			selectedYear: number | null;
			selectedMonth: number | null;
			selectedProjectPath: string | null;
			collapsed: boolean;
			onToggleCollapse: () => void;
			onSelectAllTime: () => void;
			onSelectYear: (year: number) => void;
			onSelectMonth: (year: number, month: number | null) => void;
			onSelectProject: (path: string) => void;
		}
	): void {
		const strings = t();
		const now = new Date();
		const nowYear = now.getFullYear();
		const nowMonth = now.getMonth() + 1;
		const todayISO = formatDateISO(now);

		const card = parent.createDiv({
			cls: `card-time-chart card-gantt-card ${opts.collapsed ? "is-collapsed" : ""}`,
		});

		// Projects active in opts.chartYear, sorted chronologically by start date (highlights stand out visually)
		const yearProjects = opts.projects
			.filter((p) => this.host.store.matchesTimeScope(p.entry, opts.chartYear, null))
			.sort((a, b) => {
				const sa = a.entry.startDate || a.entry.date;
				const sb = b.entry.startDate || b.entry.date;
				if (sa !== sb) return sa.localeCompare(sb);
				return a.name.localeCompare(b.name);
			});

		const doneCount = yearProjects.filter((p) => p.status === "done").length;
		const hlCount = yearProjects.filter((p) => p.highlight).length;

		// Header row: year selector pills + summary + collapse toggle
		const head = card.createDiv({ cls: "card-chart-head" });
		const yearGroup = head.createDiv({ cls: "card-pill-group card-chart-years" });

		const allBtn = yearGroup.createEl("button", {
			cls: `card-filter-pill ${opts.selectedYear === null ? "is-active" : ""}`,
			text: strings.chartAllTime,
			attr: { type: "button" },
		});
		allBtn.addEventListener("click", opts.onSelectAllTime);

		for (const y of opts.years) {
			const isYearSelected = opts.selectedYear === y;
			const isViewing = opts.selectedYear === null && opts.chartYear === y;
			const btn = yearGroup.createEl("button", {
				cls: `card-filter-pill ${isYearSelected ? "is-active" : ""} ${isViewing ? "is-viewing" : ""}`,
				text: strings.yearFormat(y),
				attr: { type: "button" },
			});
			btn.addEventListener("click", () => opts.onSelectYear(y));
		}

		const rightMeta = head.createDiv({ cls: "card-chart-meta" });
		const scopeLabel =
			opts.selectedYear !== null && opts.selectedMonth !== null
				? strings.monthFormat(opts.selectedYear, opts.selectedMonth)
				: strings.yearFormat(opts.chartYear);
		const summaryParts: string[] = [scopeLabel, strings.projectCount(yearProjects.length)];
		if (doneCount > 0) summaryParts.push(`${strings.projectStatusDone} ${doneCount}`);
		if (hlCount > 0) summaryParts.push(`★ ${hlCount}`);
		rightMeta.createSpan({ cls: "card-chart-summary", text: summaryParts.join(" · ") });

		const foldBtn = rightMeta.createEl("button", {
			cls: "card-cal-nav-btn",
			attr: {
				type: "button",
				title: opts.collapsed ? strings.chartExpandHint : strings.chartCollapseHint,
				"aria-label": opts.collapsed ? strings.chartExpandHint : strings.chartCollapseHint,
			},
		});
		setIcon(foldBtn, opts.collapsed ? "chevron-down" : "chevron-up");
		foldBtn.addEventListener("click", opts.onToggleCollapse);

		if (opts.collapsed) return;

		// Date-to-percentage helper within opts.chartYear (Jan 1 = 0%, Dec 31 = 100%)
		const yearStartMs = new Date(`${opts.chartYear}-01-01T00:00:00`).getTime();
		const yearEndMs = new Date(`${opts.chartYear + 1}-01-01T00:00:00`).getTime();
		const yearSpanMs = Math.max(1, yearEndMs - yearStartMs);
		const toPct = (iso: string): number => {
			const ms = new Date(`${iso}T00:00:00`).getTime();
			const ratio = (ms - yearStartMs) / yearSpanMs;
			return Math.max(0, Math.min(100, ratio * 100));
		};
		const toEndPct = (iso: string): number => {
			const ms = new Date(`${iso}T00:00:00`).getTime() + 86400000;
			const ratio = (ms - yearStartMs) / yearSpanMs;
			return Math.max(0, Math.min(100, ratio * 100));
		};
		const shortDate = (iso: string): string => {
			const parts = iso.split("-");
			if (parts.length !== 3) return iso;
			return `${Number(parts[1])}.${Number(parts[2])}`;
		};

		const scrollWrap = card.createDiv({ cls: "card-gantt-scroll" });
		const gantt = scrollWrap.createDiv({ cls: "card-gantt-table" });

		// Month axis header (clickable months to filter!)
		const axisRow = gantt.createDiv({ cls: "card-gantt-axis" });
		axisRow.createDiv({ cls: "card-gantt-label-col card-gantt-axis-title", text: strings.yearFormat(opts.chartYear) });
		const monthsTrack = axisRow.createDiv({ cls: "card-gantt-months-head" });
		for (let m = 1; m <= 12; m++) {
			const isSelected = opts.selectedYear === opts.chartYear && opts.selectedMonth === m;
			const isCurrent = opts.chartYear === nowYear && m === nowMonth;
			const mBtn = monthsTrack.createEl("button", {
				cls: [
					"card-gantt-month-btn",
					isSelected ? "is-selected" : "",
					isCurrent ? "is-current-month" : "",
				]
					.filter(Boolean)
					.join(" "),
				text: strings.monthNames[m - 1],
				attr: { type: "button" },
			});
			mBtn.addEventListener("click", () => {
				if (isSelected) {
					opts.onSelectMonth(opts.chartYear, null);
				} else {
					opts.onSelectMonth(opts.chartYear, m);
				}
			});
		}

		if (yearProjects.length === 0) {
			gantt.createDiv({ cls: "card-gantt-empty", text: strings.emptyTimeline });
		} else {
			const body = gantt.createDiv({ cls: "card-gantt-body" });
			const showTodayLine = opts.chartYear === nowYear;
			const todayPct = showTodayLine ? toPct(todayISO) : 0;

			for (const p of yearProjects) {
				const startISO = p.entry.startDate || p.entry.date;
				let endISO = startISO;
				if (p.entry.doneDate) {
					endISO = p.entry.doneDate;
				} else if (p.status === "doing") {
					endISO = opts.chartYear === nowYear ? todayISO : `${opts.chartYear}-12-31`;
				}
				if (endISO < startISO) endISO = startISO;

				const leftPct = toPct(startISO);
				const rawRightPct = toEndPct(endISO);
				const widthPct = Math.max(4.5, rawRightPct - leftPct);
				const clampedLeft = Math.min(leftPct, 100 - widthPct);

				const isRowSelected = opts.selectedProjectPath === p.path;
				const row = body.createDiv({
					cls: `card-gantt-row ${isRowSelected ? "is-selected" : ""} ${p.highlight ? "is-highlight" : ""}`,
				});

				// Left label cell
				const labelBtn = row.createEl("button", {
					cls: "card-gantt-label-col card-gantt-name-btn",
					attr: { type: "button", title: p.name },
				});
				labelBtn.createSpan({ cls: `card-status-dot is-status-${p.status}` });
				labelBtn.createSpan({ cls: "card-gantt-name-text", text: p.name });
				if (p.highlight) {
					const star = labelBtn.createSpan({ cls: "card-star-badge" });
					setIcon(star, "star");
				}
				labelBtn.addEventListener("click", () => opts.onSelectProject(p.path));

				// Right 12-month track cell
				const track = row.createDiv({ cls: "card-gantt-track" });

				// 12 subtle month columns (highlights selected month column cleanly)
				const colsBg = track.createDiv({ cls: "card-gantt-grid-bg" });
				for (let m = 1; m <= 12; m++) {
					const isSelM = opts.selectedYear === opts.chartYear && opts.selectedMonth === m;
					colsBg.createDiv({
						cls: `card-gantt-grid-cell ${isSelM ? "is-selected" : ""}`,
					});
				}

				if (showTodayLine) {
					const todayLine = track.createDiv({ cls: "card-gantt-today-line" });
					todayLine.setCssProps({ "--card-today-left": `${todayPct}%` });
				}

				const rangeText =
					startISO === endISO
						? shortDate(startISO)
						: `${shortDate(startISO)} – ${shortDate(endISO)}`;
				const tooltipParts = [
					p.highlight ? `★ ${p.name}` : p.name,
					this.getProjectStatusLabel(p.status),
					`${startISO} → ${endISO}`,
				];
				if (p.progressTotal > 0) {
					tooltipParts.push(`${p.progressDone}/${p.progressTotal}`);
				}

				const bar = track.createEl("button", {
					cls: [
						"card-gantt-bar",
						`is-status-${p.status}`,
						p.highlight ? "is-highlight" : "",
					]
						.filter(Boolean)
						.join(" "),
					attr: { type: "button", title: tooltipParts.join(" · ") },
				});
				bar.setCssProps({
					"--card-gantt-left": `${clampedLeft}%`,
					"--card-gantt-width": `${widthPct}%`,
				});

				if (widthPct >= 14) {
					bar.createSpan({ cls: "card-gantt-bar-text", text: rangeText });
				}
				bar.addEventListener("click", () => opts.onSelectProject(p.path));
			}
		}

		// Clean bottom legend (makes screenshots self-explanatory!)
		const legend = card.createDiv({ cls: "card-chart-legend" });
		for (const item of [
			{ cls: "is-status-doing", label: strings.projectStatusDoing },
			{ cls: "is-status-done", label: strings.projectStatusDone },
			{ cls: "is-status-idea", label: strings.projectStatusIdea },
		]) {
			const leg = legend.createSpan({ cls: "card-chart-legend-item" });
			leg.createSpan({ cls: `card-status-dot ${item.cls}` });
			leg.createSpan({ text: item.label });
		}
		const hlLeg = legend.createSpan({ cls: "card-chart-legend-item" });
		hlLeg.createSpan({ cls: "card-chart-star-dot", text: "★" });
		hlLeg.createSpan({ text: strings.highlightShort });
	}

	private renderProjectsTab(root: HTMLElement): void {
		const strings = t();
		const allProjects = this.host.store.getProjects();

		if (allProjects.length === 0) {
			this.renderEmptyState(root, strings.noProjectsYet, strings.noProjectsHint);
			return;
		}

		const years = this.collectAvailableYears(allProjects.map((p) => p.entry));
		const q = this.projectSearchQuery.trim().toLowerCase();

		// Projects pool for the Gantt chart (respects highlight & search, spans all statuses so yearly roadmap is complete)
		const projectsForGantt = allProjects.filter((p) => {
			if (this.projectOnlyHighlight && !p.highlight) return false;
			if (q) {
				const haystack = [
					p.name,
					p.entry.basename,
					p.entry.bodyPreview,
					p.entry.tags.join(" "),
				]
					.join(" ")
					.toLowerCase();
				if (!haystack.includes(q)) return false;
			}
			return true;
		});

		const ganttOpts = {
			projects: projectsForGantt,
			years,
			chartYear: this.projectYearFilter ?? this.projectChartYear,
			selectedYear: this.projectYearFilter,
			selectedMonth: this.projectMonthFilter,
			selectedProjectPath: this.selectedProjectPath,
			collapsed: this.projectChartCollapsed,
			onToggleCollapse: () => {
				this.projectChartCollapsed = !this.projectChartCollapsed;
				this.render();
			},
			onSelectAllTime: () => {
				this.projectYearFilter = null;
				this.projectMonthFilter = null;
				this.render();
			},
			onSelectYear: (y: number) => {
				this.projectChartYear = y;
				this.projectYearFilter = y;
				this.projectMonthFilter = null;
				if (this.projectStatusFilter === "doing") this.projectStatusFilter = "all";
				this.render();
			},
			onSelectMonth: (y: number, m: number | null) => {
				this.projectChartYear = y;
				this.projectYearFilter = y;
				this.projectMonthFilter = m;
				if (m !== null && this.projectStatusFilter === "doing") {
					this.projectStatusFilter = "all";
				}
				this.render();
			},
			onSelectProject: (path: string) => {
				this.selectedProjectPath = path;
				const target = allProjects.find((p) => p.path === path);
				if (target && this.projectStatusFilter !== "all" && target.status !== this.projectStatusFilter) {
					this.projectStatusFilter = "all";
				}
				if (Platform.isMobile) {
					this.mobileProjectDetailOpen = true;
				}
				this.render();
			},
		};

		const filterProjects = () =>
			allProjects.filter((p) => {
				if (this.projectStatusFilter !== "all" && p.status !== this.projectStatusFilter) {
					return false;
				}
				if (this.projectOnlyHighlight && !p.highlight) return false;
				if (!this.host.store.matchesTimeScope(p.entry, this.projectYearFilter, this.projectMonthFilter)) {
					return false;
				}
				if (q) {
					const haystack = [
						p.name,
						p.entry.basename,
						p.entry.bodyPreview,
						p.entry.tags.join(" "),
					]
						.join(" ")
						.toLowerCase();
					if (!haystack.includes(q)) return false;
				}
				return true;
			});

		// ---- MOBILE TWO-LEVEL MASTER -> DETAIL (Notion / Craft style) ----
		if (Platform.isMobile) {
			const projects = filterProjects();
			const activeProj = allProjects.find((p) => p.path === this.selectedProjectPath) ?? null;

			if (this.mobileProjectDetailOpen && activeProj) {
				const backBar = root.createDiv({ cls: "card-m-back-bar" });
				const backBtn = backBar.createEl("button", {
					cls: "card-m-back-btn",
					attr: { type: "button" },
				});
				const backIco = backBtn.createSpan({ cls: "card-inline-ico" });
				setIcon(backIco, "chevron-left");
				backBtn.createSpan({ text: strings.tabProjects });
				backBtn.addEventListener("click", () => {
					this.mobileProjectDetailOpen = false;
					this.render();
				});

				const detailWrap = root.createDiv({ cls: "card-rel-detail" });
				this.renderProjectDetailPane(detailWrap, activeProj, allProjects);
				return;
			}

			// Level 1: Single-row compact filter bar + clean project card list
			const mobileBar = root.createDiv({ cls: "card-m-toolbar" });
			const stStrip = mobileBar.createDiv({ cls: "card-m-hstrip" });
			for (const opt of [
				{ id: "doing" as const, label: strings.projectStatusDoing },
				{ id: "all" as const, label: strings.all },
				{ id: "idea" as const, label: strings.projectStatusIdea },
				{ id: "done" as const, label: strings.projectStatusDone },
				{ id: "dropped" as const, label: strings.projectStatusDropped },
			]) {
				const btn = stStrip.createEl("button", {
					cls: `card-filter-pill ${this.projectStatusFilter === opt.id ? "is-active" : ""}`,
					text: opt.label,
					attr: { type: "button" },
				});
				btn.addEventListener("click", () => {
					this.projectStatusFilter = opt.id;
					this.render();
				});
			}
			const hlBtn = stStrip.createEl("button", {
				cls: `card-filter-pill card-highlight-filter ${this.projectOnlyHighlight ? "is-active" : ""}`,
				attr: { type: "button" },
			});
			const starIco = hlBtn.createSpan({ cls: "card-inline-ico" });
			setIcon(starIco, "star");
			hlBtn.createSpan({ text: strings.highlightShort });
			hlBtn.addEventListener("click", () => {
				this.projectOnlyHighlight = !this.projectOnlyHighlight;
				this.render();
			});

			const iconTools = mobileBar.createDiv({ cls: "card-m-tool-icons" });
			const ganttBtn = iconTools.createEl("button", {
				cls: `card-m-icon-btn ${!this.projectChartCollapsed || this.projectYearFilter !== null ? "is-active" : ""}`,
				attr: { type: "button", "aria-label": strings.tabProjects },
			});
			setIcon(ganttBtn, "gantt-chart");
			ganttBtn.addEventListener("click", () => {
				this.projectChartCollapsed = !this.projectChartCollapsed;
				this.render();
			});

			const searchBtn = iconTools.createEl("button", {
				cls: `card-m-icon-btn ${this.mobileProjectSearchOpen || q ? "is-active" : ""}`,
				attr: { type: "button", "aria-label": strings.projectSearchPlaceholder },
			});
			setIcon(searchBtn, "search");
			searchBtn.addEventListener("click", () => {
				this.mobileProjectSearchOpen = !this.mobileProjectSearchOpen;
				this.render();
			});

			if (this.mobileProjectSearchOpen || q) {
				const drawer = root.createDiv({ cls: "card-m-drawer" });
				const searchIn = drawer.createEl("input", {
					cls: "card-search-input",
					attr: {
						type: "text",
						placeholder: strings.projectSearchPlaceholder,
						value: this.projectSearchQuery,
						"data-card-search": "projects",
					},
				});
				searchIn.addEventListener("input", () => {
					this.projectSearchQuery = searchIn.value;
					this.render();
				});
			}

			if (!this.projectChartCollapsed) {
				this.renderProjectGanttChart(root, ganttOpts);
			}

			if (projects.length === 0) {
				this.renderEmptyState(root, strings.emptyTimeline, "");
				return;
			}

			const listEl = root.createDiv({ cls: "card-m-project-list" });
			for (const p of projects) {
				const card = listEl.createDiv({ cls: "card-item card-m-project-card" });
				const topRow = card.createDiv({ cls: "card-m-project-top" });
				const left = topRow.createDiv({ cls: "card-project-list-title" });
				left.createSpan({ cls: `card-status-dot is-status-${p.status}` });
				left.createSpan({ cls: "card-m-project-name", text: p.name });
				if (p.highlight) {
					const st = left.createSpan({ cls: "card-star-badge" });
					setIcon(st, "star");
				}
				const chev = topRow.createSpan({ cls: "card-m-project-chev" });
				setIcon(chev, "chevron-right");

				const metaLine = card.createDiv({ cls: "card-m-project-meta" });
				const dateStr = p.entry.startDate || p.entry.date;
				metaLine.createSpan({
					text: p.entry.doneDate
						? `${this.getProjectStatusLabel(p.status)} · ${dateStr} → ${p.entry.doneDate}`
						: `${this.getProjectStatusLabel(p.status)} · ${dateStr}`,
				});
				if (p.progressTotal > 0) {
					const pct = Math.round((p.progressDone / p.progressTotal) * 100);
					metaLine.createSpan({ text: `${p.progressDone}/${p.progressTotal} (${pct}%)` });
				}

				if (p.progressTotal > 0) {
					const pct = Math.round((p.progressDone / p.progressTotal) * 100);
					const track = card.createDiv({ cls: "card-progress-track" });
					const fill = track.createDiv({ cls: "card-progress-fill" });
					fill.setCssProps({ "--card-progress": `${pct}%` });
				}

				card.addEventListener("click", () => {
					this.selectedProjectPath = p.path;
					this.mobileProjectDetailOpen = true;
					this.render();
				});
			}
			return;
		}

		// ---- DESKTOP: Gantt + Full Filter Bar + Split Pane ----
		this.renderProjectGanttChart(root, ganttOpts);

		// Top compact filter bar
		const filterBar = root.createDiv({ cls: "card-filter-panel" });
		const row1 = filterBar.createDiv({ cls: "card-filter-row" });
		const stGroup = row1.createDiv({ cls: "card-pill-group" });
		for (const opt of [
			{ id: "doing" as const, label: strings.projectStatusDoing },
			{ id: "all" as const, label: strings.all },
			{ id: "idea" as const, label: strings.projectStatusIdea },
			{ id: "done" as const, label: strings.projectStatusDone },
			{ id: "dropped" as const, label: strings.projectStatusDropped },
		]) {
			const btn = stGroup.createEl("button", {
				cls: `card-filter-pill ${this.projectStatusFilter === opt.id ? "is-active" : ""}`,
				text: opt.label,
				attr: { type: "button" },
			});
			btn.addEventListener("click", () => {
				this.projectStatusFilter = opt.id;
				this.render();
			});
		}

		const hlBtn = stGroup.createEl("button", {
			cls: `card-filter-pill card-highlight-filter ${this.projectOnlyHighlight ? "is-active" : ""}`,
			attr: { type: "button" },
		});
		const starIco = hlBtn.createSpan({ cls: "card-inline-ico" });
		setIcon(starIco, "star");
		hlBtn.createSpan({ text: strings.onlyHighlight });
		hlBtn.addEventListener("click", () => {
			this.projectOnlyHighlight = !this.projectOnlyHighlight;
			this.render();
		});

		const searchWrap = row1.createDiv({ cls: "card-search-wrap" });
		const searchIn = searchWrap.createEl("input", {
			cls: "card-search-input",
			attr: {
				type: "text",
				placeholder: strings.projectSearchPlaceholder,
				value: this.projectSearchQuery,
				"data-card-search": "projects",
			},
		});
		searchIn.addEventListener("input", () => {
			this.projectSearchQuery = searchIn.value;
			this.render();
		});

		const hasFilters = Boolean(
			this.projectStatusFilter !== "doing" ||
				this.projectOnlyHighlight ||
				this.projectYearFilter !== null ||
				q
		);
		if (hasFilters) {
			const clearBtn = row1.createEl("button", {
				cls: "card-mini-btn card-summary-clear",
				text: strings.clearFilters,
				attr: { type: "button" },
			});
			clearBtn.addEventListener("click", () => {
				this.projectStatusFilter = "doing";
				this.projectOnlyHighlight = false;
				this.projectYearFilter = null;
				this.projectMonthFilter = null;
				this.projectSearchQuery = "";
				this.render();
			});
		}

		const projects = filterProjects();

		if (projects.length === 0) {
			this.renderEmptyState(root, strings.emptyTimeline, "");
			return;
		}

		const chosen =
			projects.find((p) => p.path === this.selectedProjectPath) ?? projects[0];
		if (chosen) {
			this.selectedProjectPath = chosen.path;
		}

		const layout = root.createDiv({ cls: "card-rel-split card-projects-split" });

		// Left column: project list
		const listCol = layout.createDiv({ cls: "card-rel-list card-mobile-hstrip" });
		for (const p of projects) {
			const isActive = chosen?.path === p.path;
			const row = listCol.createDiv({
				cls: `card-rel-list-item card-project-list-item ${isActive ? "is-active" : ""}`,
			});
			const info = row.createDiv({ cls: "card-topic-list-info" });
			const titleLine = info.createDiv({ cls: "card-project-list-title" });
			titleLine.createSpan({ cls: `card-status-dot is-status-${p.status}` });
			titleLine.createSpan({ cls: "card-rel-doc-title", text: p.name });
			if (p.highlight) {
				const st = titleLine.createSpan({ cls: "card-star-badge" });
				setIcon(st, "star");
			}
			const dateStr = p.entry.startDate || p.entry.date;
			const subText = p.entry.doneDate
				? `${dateStr} → ${p.entry.doneDate}`
				: `${this.getProjectStatusLabel(p.status)} · ${dateStr}`;
			info.createDiv({ cls: "card-rel-doc-sub", text: subText });

			if (p.progressTotal > 0) {
				row.createSpan({
					cls: "card-pill-count",
					text: `${p.progressDone}/${p.progressTotal}`,
				});
			}

			row.addEventListener("click", () => {
				this.selectedProjectPath = p.path;
				this.render();
			});
		}

		// Right column: selected project detail
		const detailCol = layout.createDiv({ cls: "card-rel-detail" });
		if (!chosen) return;
		this.renderProjectDetailPane(detailCol, chosen, allProjects);
	}

	private renderProjectDetailPane(
		detailCol: HTMLElement,
		chosen: ProjectStat,
		allProjects: ProjectStat[]
	): void {
		const strings = t();

		const banner = detailCol.createDiv({ cls: "card-rel-banner" });
		const head = banner.createDiv({ cls: "card-rel-detail-head" });

		const titleCluster = head.createDiv({ cls: "card-project-title-cluster" });
		titleCluster.createEl("h3", { cls: "card-sub-title", text: chosen.name });

		const hlToggle = titleCluster.createEl("button", {
			cls: `card-highlight-pill ${chosen.highlight ? "is-active" : ""}`,
			attr: { type: "button", title: strings.highlightLabel },
		});
		const hlIco = hlToggle.createSpan({ cls: "card-inline-ico" });
		setIcon(hlIco, "star");
		hlToggle.createSpan({ text: strings.highlightShort });
		hlToggle.addEventListener("click", () => {
			const next = !chosen.highlight;
			this.host.store.patchEntry(chosen.path, { highlight: next });
			void this.host.manager.toggleProjectHighlight(chosen.entry.file, next);
		});

		const headActions = head.createDiv({ cls: "card-rel-detail-actions" });
		const openBtn = headActions.createEl("button", {
			cls: "card-mini-btn",
			text: strings.openNote,
			attr: { type: "button" },
		});
		openBtn.addEventListener("click", () => {
			void openFileSafely(this.app, chosen.entry.file);
		});

		const newTodoBtn = headActions.createEl("button", {
			cls: "card-mini-btn card-accent-soft",
			text: strings.newProjectTodoBtn,
			attr: { type: "button" },
		});
		newTodoBtn.addEventListener("click", () => {
			void this.host.manager.createNewRecord({
				todoStatus: "todo",
				project: chosen.entry.basename,
			});
		});

		// Project status switcher + dates
		const metaLine = banner.createDiv({ cls: "card-project-banner-meta" });
		const pStatusGroup = metaLine.createDiv({ cls: "card-hb-status-group" });
		for (const st of ["idea", "doing", "done", "dropped"] as ProjectStatus[]) {
			const active = chosen.status === st;
			const btn = pStatusGroup.createEl("button", {
				cls: `card-status-pill is-status-${st} ${active ? "is-active" : ""}`,
				text: this.getProjectStatusLabel(st),
				attr: { type: "button" },
			});
			btn.addEventListener("click", () => {
				if (chosen.status === st) return;
				const todayISO = formatDateISO(new Date());
				const patch: Partial<RecordEntry> = { projectStatus: st, isProject: true };
				if (!chosen.entry.startDate) patch.startDate = chosen.entry.date || todayISO;
				if (st === "done") patch.doneDate = todayISO;
				else if (chosen.entry.doneDate) patch.doneDate = "";
				this.host.store.patchEntry(chosen.path, patch);
				void this.host.manager.setProjectStatus(chosen.entry.file, st, chosen.entry);
			});
		}

		const startDisp = chosen.entry.startDate || chosen.entry.date;
		if (startDisp) {
			metaLine.createSpan({
				cls: "card-topic-meta",
				text: chosen.entry.doneDate
					? `${strings.startDateLabel} ${startDisp} · ${strings.doneDateLabel} ${chosen.entry.doneDate}`
					: `${strings.startDateLabel} ${startDisp}`,
			});
		}

		if (chosen.entry.bodyPreview) {
			banner.createDiv({ cls: "card-rel-banner-preview", text: chosen.entry.bodyPreview });
		}

		// Progress bar
		if (chosen.todos.length > 0) {
			const pct =
				chosen.progressTotal > 0
					? Math.round((chosen.progressDone / chosen.progressTotal) * 100)
					: 0;
			const progWrap = banner.createDiv({ cls: "card-project-progress" });
			const progHead = progWrap.createDiv({ cls: "card-project-progress-head" });
			progHead.createSpan({
				text: `${chosen.progressDone} / ${chosen.progressTotal} (${pct}%)`,
			});
			const breakdown: string[] = [];
			if (chosen.todoCounts.doing > 0) breakdown.push(`${strings.todoStatusDoing} ${chosen.todoCounts.doing}`);
			if (chosen.todoCounts.todo > 0) breakdown.push(`${strings.todoStatusTodo} ${chosen.todoCounts.todo}`);
			if (chosen.todoCounts.done > 0) breakdown.push(`${strings.todoStatusDone} ${chosen.todoCounts.done}`);
			if (chosen.todoCounts.dropped > 0) breakdown.push(`${strings.todoStatusDropped} ${chosen.todoCounts.dropped}`);
			progHead.createSpan({ cls: "card-topic-meta", text: breakdown.join(" · ") });

			const track = progWrap.createDiv({ cls: "card-progress-track" });
			const fill = track.createDiv({ cls: "card-progress-fill" });
			fill.setCssProps({ "--card-progress": `${pct}%` });
		}

		// Sub-tab switch: Project Todos vs Related Docs (for retrospective)
		const subSwitch = detailCol.createDiv({ cls: "card-pill-group" });
		for (const st of [
			{ id: "todos" as const, label: `${strings.projectSubTodos} (${chosen.todos.length})` },
			{ id: "docs" as const, label: `${strings.projectSubDocs} (${chosen.relatedDocs.length})` },
		]) {
			const btn = subSwitch.createEl("button", {
				cls: `card-filter-pill ${this.projectDetailSubTab === st.id ? "is-active" : ""}`,
				text: st.label,
				attr: { type: "button" },
			});
			btn.addEventListener("click", () => {
				this.projectDetailSubTab = st.id;
				this.render();
			});
		}

		if (this.projectDetailSubTab === "todos") {
			if (chosen.todos.length === 0) {
				this.renderEmptyState(detailCol, strings.noProjectTodos, "", {
					label: strings.newProjectTodoBtn,
					onClick: () => {
						void this.host.manager.createNewRecord({
							todoStatus: "todo",
							project: chosen.entry.basename,
						});
					},
				});
			} else {
				const list = detailCol.createDiv({ cls: "card-day-cards" });
				for (const td of chosen.todos) {
					this.renderTodoCard(list, td, allProjects, false);
				}
			}
		} else {
			if (chosen.relatedDocs.length === 0) {
				this.renderEmptyState(detailCol, strings.noProjectDocs, strings.noProjectDocsHint);
			} else {
				this.renderGroupedCardStream(detailCol, chosen.relatedDocs);
			}
		}
	}

	// =========================================================================
	// TAB 4: TOPICS (Browse by Tag — Split Layout matching Relations)
	// =========================================================================

	private renderTopicsTab(root: HTMLElement): void {
		const strings = t();
		const settings = this.host.getSettings();
		const allTopics = this.host.store.getTopics();

		if (allTopics.length === 0) {
			this.renderEmptyState(root, strings.emptyTopics, strings.emptyTopicsHint);
			return;
		}

		const q = this.topicSearchQuery.trim().toLowerCase();
		const topics = q
			? allTopics.filter((tp) => tp.tag.toLowerCase().includes(q))
			: allTopics;

		const chosen =
			topics.find((tp) => tp.tag === this.activeTopic) ??
			topics[0] ??
			allTopics.find((tp) => tp.tag === this.activeTopic) ??
			allTopics[0];
		if (chosen) {
			this.activeTopic = chosen.tag;
		}

		// ---- MOBILE: Single-row topic pills + filter icon (zero redundant banner!) ----
		if (Platform.isMobile) {
			const mobileBar = root.createDiv({ cls: "card-m-toolbar" });
			const topicStrip = mobileBar.createDiv({ cls: "card-m-hstrip" });
			for (const tp of allTopics) {
				const isActive = chosen?.tag === tp.tag;
				const btn = topicStrip.createEl("button", {
					cls: `card-filter-pill ${isActive ? "is-active" : ""}`,
					attr: { type: "button" },
				});
				btn.createSpan({ text: `#${tp.tag}` });
				btn.createSpan({ cls: "card-pill-count", text: String(tp.count) });
				btn.addEventListener("click", () => {
					this.activeTopic = tp.tag;
					this.topicDatePreset = "all";
					this.topicSource = "";
					this.render();
				});
			}

			const hasTopicFilter = this.topicDatePreset !== "all" || Boolean(this.topicSource);
			const iconTools = mobileBar.createDiv({ cls: "card-m-tool-icons" });
			const fBtn = iconTools.createEl("button", {
				cls: `card-m-icon-btn ${this.mobileTopicFilterOpen || hasTopicFilter ? "is-active" : ""}`,
				attr: { type: "button", "aria-label": strings.dateAll },
			});
			setIcon(fBtn, "sliders-horizontal");
			fBtn.addEventListener("click", () => {
				this.mobileTopicFilterOpen = !this.mobileTopicFilterOpen;
				this.render();
			});

			if (!chosen) return;

			if (this.mobileTopicFilterOpen || hasTopicFilter) {
				const filterBar = root.createDiv({ cls: "card-filter-panel" });
				const rowA = filterBar.createDiv({ cls: "card-filter-row" });
				const dGroup = rowA.createDiv({ cls: "card-pill-group" });
				for (const p of [
					{ id: "all" as DatePreset, label: strings.dateAll },
					{ id: "week" as DatePreset, label: strings.dateWeek },
					{ id: "month" as DatePreset, label: strings.dateMonth },
					{ id: "last-month" as DatePreset, label: strings.dateLastMonth },
				]) {
					const btn = dGroup.createEl("button", {
						cls: `card-filter-pill ${this.topicDatePreset === p.id ? "is-active" : ""}`,
						text: p.label,
						attr: { type: "button" },
					});
					btn.addEventListener("click", () => {
						this.topicDatePreset = p.id;
						this.render();
					});
				}

				const sGroup = rowA.createDiv({ cls: "card-pill-group" });
				const allBtn = sGroup.createEl("button", {
					cls: `card-filter-pill ${this.topicSource === "" ? "is-active" : ""}`,
					text: strings.all,
					attr: { type: "button" },
				});
				allBtn.addEventListener("click", () => {
					this.topicSource = "";
					this.render();
				});
				for (const src of settings.sources) {
					const btn = sGroup.createEl("button", {
						cls: `card-filter-pill ${this.topicSource === src.label ? "is-active" : ""}`,
						attr: { type: "button" },
					});
					const dot = btn.createSpan({ cls: "card-dot" });
					dot.setCssProps({ "--card-dot-color": src.color });
					btn.createSpan({ text: src.label });
					btn.addEventListener("click", () => {
						this.topicSource = this.topicSource === src.label ? "" : src.label;
						this.render();
					});
				}
			}

			const filtered = this.filterRecords(this.host.store.getRecords(), {
				datePreset: this.topicDatePreset,
				tags: new Set([chosen.tag]),
				tagMode: "and",
				source: this.topicSource,
				query: "",
			});
			const pinnedRecords = filtered.filter((r) => r.pinnedTopics.includes(chosen.tag));
			const regularRecords = filtered.filter((r) => !r.pinnedTopics.includes(chosen.tag));

			if (filtered.length === 0) {
				this.renderEmptyState(root, strings.emptyTimeline, "");
			} else {
				if (pinnedRecords.length > 0) {
					const pinnedSection = root.createDiv({ cls: "card-pinned-section" });
					const pinnedHead = pinnedSection.createDiv({ cls: "card-pinned-heading" });
					const pinIco = pinnedHead.createSpan({ cls: "card-pinned-heading-icon" });
					setIcon(pinIco, "pin");
					pinnedHead.createSpan({ text: strings.pinnedSectionTitle });
					pinnedHead.createSpan({ cls: "card-pill-count", text: String(pinnedRecords.length) });

					const pinnedCards = pinnedSection.createDiv({ cls: "card-pinned-cards" });
					for (const rec of pinnedRecords) {
						this.renderRecordCard(pinnedCards, rec, {
							topicPinContext: { topic: chosen.tag, isPinned: true },
							showDateInMeta: true,
						});
					}
				}
				if (regularRecords.length > 0) {
					this.renderGroupedCardStream(root, regularRecords, {
						topicPinContext: { topic: chosen.tag, isPinned: false },
					});
				}
			}
			return;
		}

		// ---- DESKTOP: Split Layout ----
		const layout = root.createDiv({ cls: "card-rel-split card-topics-split" });

		// Left column
		const listCol = layout.createDiv({ cls: "card-rel-list card-mobile-hstrip" });
		const searchIn = listCol.createEl("input", {
			cls: "card-search-input card-rel-doc-search",
			attr: {
				type: "text",
				placeholder: strings.topicSearchPlaceholder,
				value: this.topicSearchQuery,
				"data-card-search": "topics",
			},
		});
		searchIn.addEventListener("input", () => {
			this.topicSearchQuery = searchIn.value;
			this.render();
		});

		if (topics.length === 0) {
			listCol.createDiv({ cls: "card-muted-note", text: strings.emptyTopics });
		} else {
			for (const tp of topics) {
				const isActive = chosen?.tag === tp.tag;
				const row = listCol.createDiv({
					cls: `card-rel-list-item card-topic-list-item ${isActive ? "is-active" : ""}`,
				});
				const info = row.createDiv({ cls: "card-topic-list-info" });
				info.createDiv({ cls: "card-rel-doc-title", text: `#${tp.tag}` });
				info.createDiv({
					cls: "card-rel-doc-sub",
					text: `${strings.latestPrefix} ${tp.latestDate}`,
				});
				row.createSpan({ cls: "card-pill-count", text: String(tp.count) });
				row.addEventListener("click", () => {
					this.activeTopic = tp.tag;
					this.topicDatePreset = "all";
					this.topicSource = "";
					this.render();
				});
			}
		}

		// Right column: selected topic banner + filters + record stream
		const detailCol = layout.createDiv({ cls: "card-rel-detail" });
		if (!chosen) return;

		const banner = detailCol.createDiv({ cls: "card-rel-banner" });
		const head = banner.createDiv({ cls: "card-rel-detail-head" });
		head.createEl("h3", { cls: "card-sub-title", text: `#${chosen.tag}` });

		if (Platform.isMobile) {
			const hasTopicFilter = this.topicDatePreset !== "all" || Boolean(this.topicSource);
			const fBtn = head.createEl("button", {
				cls: `card-m-icon-btn ${this.mobileTopicFilterOpen || hasTopicFilter ? "is-active" : ""}`,
				attr: { type: "button", "aria-label": strings.dateAll },
			});
			setIcon(fBtn, "sliders-horizontal");
			fBtn.addEventListener("click", () => {
				this.mobileTopicFilterOpen = !this.mobileTopicFilterOpen;
				this.render();
			});
		} else {
			const newInTopicBtn = head.createEl("button", {
				cls: "card-mini-btn card-accent-soft",
				text: `+ ${strings.newRecordBtn}`,
				attr: { type: "button" },
			});
			newInTopicBtn.addEventListener("click", () => {
				const opts: NewRecordOptions = { tags: [chosen.tag] };
				if (this.topicSource) opts.source = this.topicSource;
				void this.host.manager.createNewRecord(opts);
			});
		}

		const metaRow = banner.createDiv({ cls: "card-topic-sources" });
		metaRow.createSpan({
			cls: "card-topic-meta",
			text: `${strings.recordCount(chosen.count)} · ${strings.latestPrefix} ${chosen.latestDate}`,
		});
		for (const src of settings.sources) {
			const cnt = chosen.sourceCounts[src.label] ?? 0;
			if (cnt === 0) continue;
			const item = metaRow.createSpan({ cls: "card-topic-src-item" });
			const dot = item.createSpan({ cls: "card-dot" });
			dot.setCssProps({ "--card-dot-color": src.color });
			item.createSpan({ text: `${src.label} ${cnt}` });
		}

		// Compact date + source filters inside the topic pane (on mobile, toggled via icon!)
		const showTopicFilterBar =
			!Platform.isMobile ||
			this.mobileTopicFilterOpen ||
			this.topicDatePreset !== "all" ||
			Boolean(this.topicSource);
		if (showTopicFilterBar) {
			const filterBar = detailCol.createDiv({ cls: "card-filter-panel" });
			const rowA = filterBar.createDiv({ cls: "card-filter-row" });
			const dGroup = rowA.createDiv({ cls: "card-pill-group" });
			for (const p of [
				{ id: "all" as DatePreset, label: strings.dateAll },
				{ id: "week" as DatePreset, label: strings.dateWeek },
				{ id: "month" as DatePreset, label: strings.dateMonth },
				{ id: "last-month" as DatePreset, label: strings.dateLastMonth },
			]) {
				const btn = dGroup.createEl("button", {
					cls: `card-filter-pill ${this.topicDatePreset === p.id ? "is-active" : ""}`,
					text: p.label,
					attr: { type: "button" },
				});
				btn.addEventListener("click", () => {
					this.topicDatePreset = p.id;
					this.render();
				});
			}

			const sGroup = rowA.createDiv({ cls: "card-pill-group" });
			const allBtn = sGroup.createEl("button", {
				cls: `card-filter-pill ${this.topicSource === "" ? "is-active" : ""}`,
				text: strings.all,
				attr: { type: "button" },
			});
			allBtn.addEventListener("click", () => {
				this.topicSource = "";
				this.render();
			});
			for (const src of settings.sources) {
				const btn = sGroup.createEl("button", {
					cls: `card-filter-pill ${this.topicSource === src.label ? "is-active" : ""}`,
					attr: { type: "button" },
				});
				const dot = btn.createSpan({ cls: "card-dot" });
				dot.setCssProps({ "--card-dot-color": src.color });
				btn.createSpan({ text: src.label });
				btn.addEventListener("click", () => {
					this.topicSource = this.topicSource === src.label ? "" : src.label;
					this.render();
				});
			}
		}

		const filtered = this.filterRecords(this.host.store.getRecords(), {
			datePreset: this.topicDatePreset,
			tags: new Set([chosen.tag]),
			tagMode: "and",
			source: this.topicSource,
			query: "",
		});

		const pinnedRecords = filtered.filter((r) => r.pinnedTopics.includes(chosen.tag));
		const regularRecords = filtered.filter((r) => !r.pinnedTopics.includes(chosen.tag));

		detailCol.createDiv({ cls: "card-summary-bar", text: strings.recordCount(filtered.length) });
		if (filtered.length === 0) {
			this.renderEmptyState(detailCol, strings.emptyTimeline, "");
		} else {
			if (pinnedRecords.length > 0) {
				const pinnedSection = detailCol.createDiv({ cls: "card-pinned-section" });
				const pinnedHead = pinnedSection.createDiv({ cls: "card-pinned-heading" });
				const pinIco = pinnedHead.createSpan({ cls: "card-pinned-heading-icon" });
				setIcon(pinIco, "pin");
				pinnedHead.createSpan({ text: strings.pinnedSectionTitle });
				pinnedHead.createSpan({ cls: "card-pill-count", text: String(pinnedRecords.length) });

				const pinnedCards = pinnedSection.createDiv({ cls: "card-pinned-cards" });
				for (const rec of pinnedRecords) {
					this.renderRecordCard(pinnedCards, rec, {
						topicPinContext: { topic: chosen.tag, isPinned: true },
						showDateInMeta: true,
					});
				}
			}

			if (regularRecords.length > 0) {
				this.renderGroupedCardStream(detailCol, regularRecords, {
					topicPinContext: { topic: chosen.tag, isPinned: false },
				});
			}
		}
	}

	// =========================================================================
	// TAB 3: RELATIONS (People & Bidirectional Document Graph)
	// =========================================================================

	private renderRelationsTab(root: HTMLElement): void {
		const strings = t();

		// Sub-tab switch
		const subBar = root.createDiv({ cls: "card-rel-subbar" });
		const switchWrap = subBar.createDiv({ cls: "card-pill-group" });
		for (const st of [
			{ id: "people" as RelationsSubTab, label: strings.subPeople, icon: "users" },
			{ id: "docs" as RelationsSubTab, label: strings.subDocs, icon: "file-symlink" },
		]) {
			const btn = switchWrap.createEl("button", {
				cls: `card-filter-pill ${this.relationsSubTab === st.id ? "is-active" : ""}`,
				attr: { type: "button" },
			});
			const ico = btn.createSpan({ cls: "card-inline-ico" });
			setIcon(ico, st.icon);
			btn.createSpan({ text: st.label });
			btn.addEventListener("click", () => {
				this.relationsSubTab = st.id;
				this.render();
			});
		}

		// Breadcrumb trail (for seamless drill-down!)
		if (this.breadcrumbs.length > 1) {
			const bcBar = root.createDiv({ cls: "card-breadcrumbs" });
			this.breadcrumbs.forEach((crumb, idx) => {
				if (idx > 0) {
					bcBar.createSpan({ cls: "card-bc-sep", text: "›" });
				}
				const isLast = idx === this.breadcrumbs.length - 1;
				const btn = bcBar.createEl("button", {
					cls: `card-bc-item ${isLast ? "is-current" : ""}`,
					text: crumb.label,
					attr: { type: "button" },
				});
				if (!isLast) {
					btn.addEventListener("click", () => {
						this.breadcrumbs = this.breadcrumbs.slice(0, idx + 1);
						if (crumb.kind === "person") {
							this.relationsSubTab = "people";
							this.selectedPerson = crumb.value;
						} else {
							this.relationsSubTab = "docs";
							this.selectedDocPath = crumb.value;
						}
						this.render();
					});
				}
			});
		}

		if (this.relationsSubTab === "people") {
			this.renderPeopleView(root);
		} else {
			this.renderDocRelationsView(root);
		}
	}

	private renderPeopleView(root: HTMLElement): void {
		const strings = t();
		const people = this.host.store.getPeople();
		if (people.length === 0) {
			this.renderEmptyState(root, strings.emptyPeople, strings.emptyPeopleHint);
			return;
		}

		const layout = root.createDiv({ cls: "card-rel-split card-people-split" });

		const chosen = people.find((p) => p.name === this.selectedPerson) ?? people[0];
		if (chosen) {
			this.selectedPerson = chosen.name;
		}

		// Left list (horizontal pill strip on mobile, sidebar list on desktop)
		const listCol = layout.createDiv({ cls: "card-rel-list card-mobile-hstrip" });
		for (const p of people) {
			const active = this.selectedPerson === p.name;
			const row = listCol.createDiv({ cls: `card-rel-list-item ${active ? "is-active" : ""}` });
			const nameWrap = row.createDiv({ cls: "card-rel-person-name" });
			nameWrap.createSpan({ text: `@${p.name}` });
			if (p.file) {
				const badge = nameWrap.createSpan({ cls: "card-profile-dot", attr: { title: strings.openPersonNote } });
				badge.textContent = "●";
			}
			row.createSpan({ cls: "card-pill-count", text: String(p.count) });
			row.addEventListener("click", () => {
				this.selectedPerson = p.name;
				this.personTagFilter = "";
				this.breadcrumbs = [{ kind: "person", label: `@${p.name}`, value: p.name }];
				this.render();
			});
		}

		// Right detail
		const detailCol = layout.createDiv({ cls: "card-rel-detail" });
		if (!chosen) {
			this.renderEmptyState(detailCol, strings.selectPersonHint, "");
			return;
		}

		const head = detailCol.createDiv({ cls: "card-rel-detail-head" });
		head.createEl("h3", { cls: "card-sub-title", text: `@${chosen.name}` });

		const headActions = head.createDiv({ cls: "card-rel-detail-actions" });
		const profileBtn = headActions.createEl("button", {
			cls: "card-mini-btn",
			text: chosen.file ? strings.openPersonNote : strings.createPersonNote,
			attr: { type: "button" },
		});
		profileBtn.addEventListener("click", () => {
			void this.host.manager.openOrCreatePersonNote(chosen.name);
		});

		const newWithPersonBtn = headActions.createEl("button", {
			cls: "card-mini-btn card-accent-soft",
			text: `+ ${strings.newRecordBtn}`,
			attr: { type: "button" },
		});
		newWithPersonBtn.addEventListener("click", () => {
			void this.host.manager.createNewRecord({ people: [chosen.name] });
		});

		// Tag filter inside this person's records
		const pTags = new Set<string>();
		for (const r of chosen.records) {
			for (const tg of r.tags) pTags.add(tg);
		}
		if (pTags.size > 1) {
			const tagBar = detailCol.createDiv({ cls: "card-pill-group card-rel-tag-filter" });
			const allBtn = tagBar.createEl("button", {
				cls: `card-filter-pill ${this.personTagFilter === "" ? "is-active" : ""}`,
				text: strings.all,
				attr: { type: "button" },
			});
			allBtn.addEventListener("click", () => {
				this.personTagFilter = "";
				this.render();
			});
			for (const tg of pTags) {
				const btn = tagBar.createEl("button", {
					cls: `card-filter-pill ${this.personTagFilter === tg ? "is-active" : ""}`,
					text: `#${tg}`,
					attr: { type: "button" },
				});
				btn.addEventListener("click", () => {
					this.personTagFilter = this.personTagFilter === tg ? "" : tg;
					this.render();
				});
			}
		}

		const recs = this.personTagFilter
			? chosen.records.filter((r) => r.tags.includes(this.personTagFilter))
			: chosen.records;

		detailCol.createDiv({ cls: "card-summary-bar", text: strings.recordCount(recs.length) });
		this.renderGroupedCardStream(detailCol, recs, { fromRelationsContext: true });
	}

	private renderDocRelationsView(root: HTMLElement): void {
		const strings = t();
		const allDocs = this.host.store.searchLinkableDocs(this.docSearchQuery, undefined, 40);

		const activePath = this.selectedDocPath ?? allDocs[0]?.path ?? null;
		if (activePath) {
			this.selectedDocPath = activePath;
		}

		const layout = root.createDiv({ cls: "card-rel-split" });

		// Left doc search + list
		const listCol = layout.createDiv({ cls: "card-rel-list" });
		const searchIn = listCol.createEl("input", {
			cls: "card-search-input card-rel-doc-search",
			attr: {
				type: "text",
				placeholder: strings.docSearchPlaceholder,
				value: this.docSearchQuery,
				"data-card-search": "docs",
			},
		});
		searchIn.addEventListener("input", () => {
			this.docSearchQuery = searchIn.value;
			this.render();
		});

		if (allDocs.length === 0) {
			listCol.createDiv({ cls: "card-muted-note", text: strings.emptyDocs });
		} else {
			for (const doc of allDocs) {
				const isActive = this.selectedDocPath === doc.path;
				const row = listCol.createDiv({ cls: `card-rel-list-item card-rel-doc-item ${isActive ? "is-active" : ""}` });
				const titleText = doc.displayTitle || doc.bodyFirstLine.slice(0, 26) || doc.basename;
				row.createDiv({ cls: "card-rel-doc-title", text: titleText });
				row.createDiv({
					cls: "card-rel-doc-sub",
					text: doc.tags.length > 0 ? `${doc.date} · #${doc.tags.slice(0, 2).join(" #")}` : doc.date,
				});
				row.addEventListener("click", () => {
					this.selectDocForRelations(doc.path, true);
				});
			}
		}

		// Right relation graph pane
		const detailCol = layout.createDiv({ cls: "card-rel-detail" });
		if (!activePath) {
			this.renderEmptyState(detailCol, strings.selectDocHint, "");
			return;
		}

		const rel = this.host.store.getDocRelations(activePath);

		// Selected doc banner
		const banner = detailCol.createDiv({ cls: "card-rel-banner" });
		const bHead = banner.createDiv({ cls: "card-rel-detail-head" });
		const mainLabel =
			rel.entry?.displayTitle ||
			rel.entry?.bodyFirstLine.slice(0, 40) ||
			rel.targetName;
		bHead.createEl("h3", { cls: "card-sub-title", text: mainLabel });
		if (rel.file) {
			const openBtn = bHead.createEl("button", {
				cls: "card-mini-btn",
				text: strings.openNote,
				attr: { type: "button" },
			});
			openBtn.addEventListener("click", () => {
				if (rel.file) {
					void openFileSafely(this.app, rel.file);
				}
			});
		}
		if (rel.entry?.bodyPreview) {
			banner.createDiv({ cls: "card-rel-banner-preview", text: rel.entry.bodyPreview });
		}
		if (rel.entry && (rel.entry.people.length > 0 || rel.entry.tags.length > 0)) {
			const metaLine = banner.createDiv({ cls: "card-pill-group" });
			for (const p of rel.entry.people) {
				const chip = metaLine.createEl("button", {
					cls: "card-chip card-chip-person",
					text: `@${p}`,
					attr: { type: "button" },
				});
				chip.addEventListener("click", () => {
					this.relationsSubTab = "people";
					this.selectedPerson = p;
					this.breadcrumbs.push({ kind: "person", label: `@${p}`, value: p });
					this.render();
				});
			}
			for (const tg of rel.entry.tags) {
				metaLine.createSpan({ cls: "card-chip card-chip-tag", text: `#${tg}` });
			}
		}

		// Outgoing section
		this.renderRelationSection(detailCol, strings.outgoingTitle, rel.outgoing, strings.noOutgoing);

		// Incoming (backlinks) section
		this.renderRelationSection(detailCol, strings.incomingTitle, rel.incoming, strings.noIncoming);

		// Shared people section (only show if non-empty)
		if (rel.bySharedPerson.length > 0) {
			this.renderRelationSection(
				detailCol,
				strings.sharedPersonTitle,
				rel.bySharedPerson,
				strings.noSharedPerson
			);
		}
	}

	private renderRelationSection(
		parent: HTMLElement,
		title: string,
		items: RelatedDocItem[],
		emptyText: string
	): void {
		const strings = t();
		const section = parent.createDiv({ cls: "card-rel-section" });
		const head = section.createDiv({ cls: "card-rel-section-head" });
		head.createSpan({ cls: "card-rel-section-title", text: title });
		head.createSpan({ cls: "card-pill-count", text: String(items.length) });

		if (items.length === 0) {
			section.createDiv({ cls: "card-muted-note", text: emptyText });
			return;
		}

		const list = section.createDiv({ cls: "card-rel-cards" });
		for (const item of items) {
			const row = list.createDiv({ cls: "card-rel-node" });
			const main = row.createDiv({ cls: "card-rel-node-main" });

			const label =
				item.entry?.displayTitle ||
				item.entry?.bodyFirstLine.slice(0, 36) ||
				item.target;
			const titleEl = main.createDiv({ cls: "card-rel-node-title", text: label });
			titleEl.addEventListener("click", () => {
				if (item.file) {
					void openFileSafely(this.app, item.file);
				} else {
					void this.app.workspace.openLinkText(item.target, this.selectedDocPath ?? "", true);
				}
			});

			if (item.entry?.bodyPreview && item.entry.displayTitle) {
				main.createDiv({ cls: "card-rel-node-preview", text: item.entry.bodyPreview.slice(0, 100) });
			}

			const sub = main.createDiv({ cls: "card-rel-node-sub" });
			if (item.entry?.date) sub.createSpan({ text: item.entry.date });
			if (item.sharedPeople && item.sharedPeople.length > 0) {
				sub.createSpan({ text: ` · @${item.sharedPeople.join(" @")}` });
			} else if (item.entry && item.entry.tags.length > 0) {
				sub.createSpan({ text: ` · #${item.entry.tags.slice(0, 3).join(" #")}` });
			}

			if (item.file) {
				const drillBtn = row.createEl("button", {
					cls: "card-mini-btn",
					text: `${strings.drillDown} →`,
					attr: { type: "button" },
				});
				drillBtn.addEventListener("click", () => {
					if (item.file) {
						this.selectDocForRelations(item.file.path, false);
					}
				});
			}
		}
	}

	private selectDocForRelations(docPath: string, resetBreadcrumb: boolean): void {
		this.relationsSubTab = "docs";
		this.selectedDocPath = docPath;
		const entry = this.host.store.getEntry(docPath);
		const label =
			entry?.displayTitle ||
			entry?.bodyFirstLine.slice(0, 18) ||
			entry?.basename ||
			docPath;

		if (resetBreadcrumb) {
			this.breadcrumbs = [{ kind: "doc", label, value: docPath }];
		} else {
			const existingIdx = this.breadcrumbs.findIndex(
				(b) => b.kind === "doc" && b.value === docPath
			);
			if (existingIdx >= 0) {
				this.breadcrumbs = this.breadcrumbs.slice(0, existingIdx + 1);
			} else {
				this.breadcrumbs.push({ kind: "doc", label, value: docPath });
			}
		}
		this.render();
	}

	// =========================================================================
	// SHARED CARD STREAM & FILTERING
	// =========================================================================

	private filterRecords(
		records: RecordEntry[],
		opts: {
			datePreset: DatePreset;
			customFrom?: string;
			customTo?: string;
			selectedDay?: string;
			tags: Set<string>;
			tagMode: "and" | "or";
			source: string;
			query: string;
		}
	): RecordEntry[] {
		const { from, to } = getDateRangeForPreset(
			opts.datePreset,
			opts.customFrom,
			opts.customTo,
			opts.selectedDay
		);
		const q = opts.query.trim().toLowerCase();
		const wantedTags = Array.from(opts.tags);

		return records.filter((rec) => {
			if (from && rec.date < from) return false;
			if (to && rec.date > to) return false;
			if (opts.source && rec.source !== opts.source) return false;

			if (wantedTags.length > 0) {
				if (opts.tagMode === "and") {
					if (!wantedTags.every((tg) => rec.tags.includes(tg))) return false;
				} else {
					if (!wantedTags.some((tg) => rec.tags.includes(tg))) return false;
				}
			}

			if (q) {
				const haystack = [
					rec.displayTitle ?? "",
					rec.basename,
					rec.bodyPreview,
					rec.tags.join(" "),
					rec.people.join(" "),
					rec.related.join(" "),
					rec.links.join(" "),
				]
					.join(" ")
					.toLowerCase();
				if (!haystack.includes(q)) return false;
			}
			return true;
		});
	}

	private renderGroupedCardStream(
		parent: HTMLElement,
		records: RecordEntry[],
		options: RecordCardOptions = {}
	): void {
		const strings = t();
		const stream = parent.createDiv({ cls: "card-stream" });

		let currentDate = "";
		let currentGroup: HTMLElement | null = null;

		for (const rec of records) {
			if (rec.date !== currentDate) {
				currentDate = rec.date;
				const section = stream.createDiv({ cls: "card-day-group" });
				const heading = section.createDiv({ cls: "card-day-heading" });
				heading.createSpan({ text: currentDate });
				if (options.relativeToYear && currentDate.length >= 4) {
					const diff = options.relativeToYear - Number(currentDate.slice(0, 4));
					if (diff > 0) {
						heading.createSpan({
							cls: "card-day-ago-pill",
							text: strings.yearsAgo(diff),
						});
					}
				}
				currentGroup = section.createDiv({ cls: "card-day-cards" });
			}
			if (currentGroup) {
				this.renderRecordCard(currentGroup, rec, options);
			}
		}
	}

	private async deleteRecordFile(file: TFile): Promise<void> {
		const strings = t();
		try {
			const fm = this.app.fileManager as typeof this.app.fileManager & {
				promptForDeletion?: (f: TFile) => Promise<boolean>;
			};
			if (typeof fm.promptForDeletion === "function") {
				const deleted = await fm.promptForDeletion(file);
				if (deleted) {
					new Notice(strings.noticeDeleted);
				}
			} else {
				await this.app.fileManager.trashFile(file);
				new Notice(strings.noticeDeleted);
			}
		} catch (err) {
			console.error("CARD Workflow: failed to delete record", err);
			new Notice(strings.noticeDeleteFailed);
		}
	}

	private renderRecordCard(
		parent: HTMLElement,
		rec: RecordEntry,
		options: RecordCardOptions = {}
	): void {
		const strings = t();
		const settings = this.host.getSettings();
		const fromRelationsContext = options.fromRelationsContext ?? false;
		const topicPin = options.topicPinContext;
		const cardClasses = [
			"card-item",
			topicPin?.isPinned ? "is-pinned" : "",
			rec.todoStatus ? `is-card-todo is-status-${rec.todoStatus}` : "",
			rec.isProject ? `is-card-project ${rec.highlight ? "is-highlight" : ""}` : "",
		]
			.filter(Boolean)
			.join(" ");
		const card = parent.createDiv({ cls: cardClasses });

		// Card top meta
		const meta = card.createDiv({ cls: "card-item-meta" });

		if (rec.todoStatus) {
			const st = rec.todoStatus;
			const checkBtn = meta.createEl("button", {
				cls: `card-todo-check ${st === "done" ? "is-done" : ""}`,
				attr: {
					type: "button",
					title: st === "done" ? strings.todoStatusTodo : strings.todoStatusDone,
				},
			});
			setIcon(checkBtn, st === "done" ? "check-circle-2" : "circle");
			checkBtn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				this.applyTodoStatusChange(rec, st === "done" ? "todo" : "done");
			});

			const stBtn = meta.createEl("button", {
				cls: `card-status-pill card-tl-todo-badge is-status-${st} is-active`,
				attr: { type: "button" },
			});
			const todoIco = stBtn.createSpan({ cls: "card-inline-ico" });
			setIcon(todoIco, "check-square");
			stBtn.createSpan({ text: `${strings.todoLabel} · ${this.getTodoStatusLabel(st)}` });
			stBtn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				this.openTodoStatusMenu(ev, rec);
			});

			if (rec.dueDate) {
				const dueInfo = this.formatCalmDueLabel(rec.dueDate, formatDateISO(new Date()), st);
				meta.createSpan({
					cls: `card-todo-date-chip ${dueInfo.isPast ? "is-past" : dueInfo.isSoon ? "is-soon" : ""}`,
					text: dueInfo.text,
				});
			}
		} else if (rec.isProject) {
			const pStatus = rec.projectStatus ?? "doing";
			const pBtn = meta.createEl("button", {
				cls: `card-status-pill is-status-${pStatus} is-active`,
				attr: { type: "button" },
			});
			const projIco = pBtn.createSpan({ cls: "card-inline-ico" });
			setIcon(projIco, "folder-kanban");
			pBtn.createSpan({
				text: rec.highlight
					? `★ ${strings.projectLabel} · ${this.getProjectStatusLabel(pStatus)}`
					: `${strings.projectLabel} · ${this.getProjectStatusLabel(pStatus)}`,
			});
			pBtn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				this.jumpTo({ tab: "projects", projectPath: rec.path });
			});
		}

		if (rec.source && !rec.isProject) {
			const srcOpt = settings.sources.find((s) => s.label === rec.source);
			const badge = meta.createSpan({ cls: "card-source-badge" });
			const dot = badge.createSpan({ cls: "card-dot" });
			dot.setCssProps({ "--card-dot-color": srcOpt?.color ?? "#64748b" });
			badge.createSpan({ text: rec.source });
		}

		const timePart = rec.created.split(" ")[1];
		const hasTime = Boolean(timePart && timePart !== "00:00");
		if (options.showDateInMeta && rec.date) {
			meta.createSpan({
				cls: "card-item-time",
				text: hasTime ? `${rec.date} ${timePart}` : rec.date,
			});
		} else if (hasTime) {
			meta.createSpan({ cls: "card-item-time", text: timePart });
		}

		const tagSpan = meta.createDiv({ cls: "card-item-tags" });
		if (rec.project && !rec.isProject) {
			const projBtn = tagSpan.createEl("button", {
				cls: "card-card-project",
				attr: { type: "button" },
			});
			const pIco = projBtn.createSpan({ cls: "card-inline-ico" });
			setIcon(pIco, "folder-kanban");
			projBtn.createSpan({ text: rec.project });
			projBtn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				this.jumpTo({ tab: "projects", projectName: rec.project });
			});
		}
		for (const tag of rec.tags) {
			const pill = tagSpan.createEl("button", {
				cls: "card-card-tag",
				text: `#${tag}`,
				attr: { type: "button" },
			});
			pill.addEventListener("click", (ev) => {
				ev.stopPropagation();
				this.activeTab = "topics";
				this.activeTopic = tag;
				this.topicDatePreset = "all";
				this.topicSource = "";
				this.render();
			});
		}
		for (const person of rec.people) {
			const pill = tagSpan.createEl("button", {
				cls: "card-card-person",
				text: `@${person}`,
				attr: { type: "button" },
			});
			pill.addEventListener("click", (ev) => {
				ev.stopPropagation();
				this.jumpTo({ tab: "relations", relationsSubTab: "people", personName: person });
			});
		}

		const actions = meta.createDiv({ cls: "card-item-actions" });

		if (topicPin) {
			const pinLabel = topicPin.isPinned ? strings.unpinFromTopic : strings.pinToTopic;
			const pinBtn = actions.createEl("button", {
				cls: `card-item-pin-btn ${topicPin.isPinned ? "is-pinned" : ""}`,
				attr: { type: "button", title: pinLabel, "aria-label": pinLabel },
			});
			setIcon(pinBtn, "pin");
			pinBtn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				const nextSet = new Set(rec.pinnedTopics);
				if (nextSet.has(topicPin.topic)) {
					nextSet.delete(topicPin.topic);
				} else {
					nextSet.add(topicPin.topic);
				}
				this.host.store.patchEntry(rec.path, { pinnedTopics: Array.from(nextSet) });
				void this.host.manager.toggleTopicPin(rec.file, topicPin.topic);
			});
		}

		const delBtn = actions.createEl("button", {
			cls: "card-item-del-btn",
			attr: { type: "button", title: strings.deleteRecord, "aria-label": strings.deleteRecord },
		});
		setIcon(delBtn, "trash-2");
		delBtn.addEventListener("click", (ev) => {
			ev.stopPropagation();
			void this.deleteRecordFile(rec.file);
		});

		const relBtn = actions.createEl("button", {
			cls: "card-item-rel-btn",
			attr: { type: "button", title: strings.viewRelations, "aria-label": strings.viewRelations },
		});
		setIcon(relBtn, "git-fork");
		relBtn.addEventListener("click", (ev) => {
			ev.stopPropagation();
			this.selectDocForRelations(rec.path, !fromRelationsContext);
			this.activeTab = "relations";
			this.render();
		});

		// Main clickable body (opens full-screen native editor without replacing pinned workbench)
		const main = card.createDiv({ cls: "card-item-main" });
		main.addEventListener("click", () => {
			void openFileSafely(this.app, rec.file);
		});

		// Only render heading if explicitly titled (never duplicate Scheme B auto-name!)
		if (rec.displayTitle) {
			const isCompletedTodo = rec.todoStatus === "done" || rec.todoStatus === "dropped";
			main.createDiv({
				cls: `card-item-title ${isCompletedTodo ? "is-muted-title" : ""}`,
				text: rec.displayTitle,
			});
		}

		if (rec.bodyPreview) {
			main.createDiv({ cls: "card-item-body", text: rec.bodyPreview });
		} else if (!rec.displayTitle && rec.images.length === 0) {
			main.createDiv({ cls: "card-item-empty", text: rec.basename });
		}

		// Image thumbnails
		if (rec.images.length > 0) {
			const gallery = card.createDiv({ cls: "card-item-gallery" });
			for (const imgTarget of rec.images.slice(0, 4)) {
				const srcUrl = this.resolveImageSrc(imgTarget, rec.path);
				if (!srcUrl) continue;
				const thumb = gallery.createEl("img", {
					cls: "card-item-thumb",
					attr: { src: srcUrl, alt: "", loading: "lazy" },
				});
				thumb.addEventListener("click", (ev) => {
					ev.stopPropagation();
					this.openImageLightbox(srcUrl);
				});
			}
		}

		// Footer: external links & body wikilinks (only rendered when present)
		const docTargets = Array.from(
			new Set([
				...rec.related,
				...rec.inlineLinks.filter((l) => !rec.people.includes(l)),
			])
		);
		if (rec.links.length > 0 || docTargets.length > 0) {
			const footer = card.createDiv({ cls: "card-item-footer" });

			for (const url of rec.links) {
				const a = footer.createEl("a", {
					cls: "card-foot-pill card-foot-link",
					text: `${formatLinkLabel(url)} ↗`,
					attr: { href: url, target: "_blank", rel: "noopener noreferrer", title: url },
				});
				a.addEventListener("click", (ev) => ev.stopPropagation());
			}

			for (const relTarget of docTargets) {
				const resolved = this.app.metadataCache.getFirstLinkpathDest(relTarget, rec.path);
				const targetEntry = resolved ? this.host.store.getEntry(resolved.path) : null;
				const label =
					targetEntry?.displayTitle ??
					targetEntry?.bodyFirstLine.slice(0, 18) ??
					relTarget;
				const btn = footer.createEl("button", {
					cls: "card-foot-pill card-foot-doc",
					text: `↗ ${label}`,
					attr: { type: "button" },
				});
				btn.addEventListener("click", (ev) => {
					ev.stopPropagation();
					if (resolved) {
						void openFileSafely(this.app, resolved);
					} else {
						void this.app.workspace.openLinkText(relTarget, rec.path, true);
					}
				});
			}
		}
	}

	private resolveImageSrc(target: string, sourcePath: string): string | null {
		if (/^https?:\/\//i.test(target)) return target;
		const file = this.app.metadataCache.getFirstLinkpathDest(target, sourcePath);
		if (file instanceof TFile) {
			return this.app.vault.getResourcePath(file);
		}
		return null;
	}

	private openImageLightbox(srcUrl: string): void {
		const doc = this.contentEl.ownerDocument;
		const overlay = doc.body.createDiv({ cls: "card-lightbox" });
		overlay.createEl("img", { cls: "card-lightbox-img", attr: { src: srcUrl } });
		const close = () => overlay.remove();
		overlay.addEventListener("click", close);
		const onKey = (ev: KeyboardEvent) => {
			if (ev.key === "Escape") {
				close();
				doc.removeEventListener("keydown", onKey);
			}
		};
		doc.addEventListener("keydown", onKey);
	}

	private renderEmptyState(
		parent: HTMLElement,
		title: string,
		hint: string,
		cta?: { label: string; onClick: () => void }
	): void {
		const box = parent.createDiv({ cls: "card-empty-state" });
		box.createDiv({ cls: "card-empty-title", text: title });
		if (hint) {
			box.createDiv({ cls: "card-empty-hint", text: hint });
		}
		if (cta) {
			const btn = box.createEl("button", {
				cls: "card-empty-cta",
				text: cta.label,
				attr: { type: "button" },
			});
			btn.addEventListener("click", cta.onClick);
		}
	}
}
