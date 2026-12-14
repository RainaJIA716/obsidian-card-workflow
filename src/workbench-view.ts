import { ItemView, setIcon, TFile, type WorkspaceLeaf } from "obsidian";
import { t } from "./i18n";
import type { CardIndexStore } from "./index-store";
import type { NewRecordOptions, RecordManager } from "./record-manager";
import {
	VIEW_TYPE_WORKBENCH,
	type CardSettings,
	type DatePreset,
	type RecordEntry,
	type RelatedDocItem,
	type RelationsSubTab,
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

export class CardWorkbenchView extends ItemView {
	private host: WorkbenchHost;
	private unsubscribe: (() => void) | null = null;

	// Navigation state
	private activeTab: WorkbenchTab = "timeline";

	// Timeline tab filter state (Calendar-driven time + Source + Search)
	private selectedDay = ""; // YYYY-MM-DD when a day is picked in calendar
	private selectedMonth = ""; // YYYY-MM when whole month is picked in calendar
	private selectedSource = ""; // "" = all
	private searchQuery = "";
	private calYear = new Date().getFullYear();
	private calMonth = new Date().getMonth() + 1;
	private mobileCalendarCollapsed = false;

	// Topics tab state
	private activeTopic: string | null = null;
	private topicSearchQuery = "";
	private topicDatePreset: DatePreset = "all";
	private topicSource = "";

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
				const parts = target.date.split("-");
				if (parts.length === 3) {
					this.calYear = Number(parts[0]) || this.calYear;
					this.calMonth = Number(parts[1]) || this.calMonth;
				}
			}
		} else if (target.tab === "topics") {
			this.activeTopic = target.tag ?? null;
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
			if (activeDateForNew) {
				opts.date = activeDateForNew;
			}
			void this.host.manager.createNewRecord(opts);
		});

		// ---- Main Body ----
		const body = container.createDiv({ cls: "card-wb-body" });
		if (this.activeTab === "timeline") {
			this.renderTimelineTab(body);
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

		// Apply calendar day or month scope
		let filtered = sourceAndSearchMatched;
		if (this.selectedDay) {
			filtered = filtered.filter((r) => r.date === this.selectedDay);
		} else if (this.selectedMonth) {
			filtered = filtered.filter((r) => r.date.startsWith(this.selectedMonth));
		}

		// Two-column split matching Topics & Relations: Left = Calendar, Right = Toolbar + Stream
		const split = root.createDiv({ cls: "card-cal-split" });

		// Left sticky column: always-on Calendar
		const calCol = split.createDiv({ cls: "card-cal-col" });
		this.renderMiniCalendar(calCol, sourceAndSearchMatched);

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

		// Status & active date scope row
		const countBar = streamCol.createDiv({ cls: "card-summary-bar" });
		const leftMeta = countBar.createDiv({ cls: "card-summary-left" });
		if (this.selectedDay) {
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
				this.selectedDay = "";
				this.selectedMonth = "";
				this.selectedSource = "";
				this.searchQuery = "";
				this.render();
			});
		}

		if (filtered.length === 0) {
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

		this.renderGroupedCardStream(streamCol, filtered);
	}

	private getActiveSelectedDate(): string | null {
		if (this.activeTab !== "timeline") return null;
		if (this.selectedDay) return this.selectedDay;
		return null;
	}

	private renderMiniCalendar(parent: HTMLElement, recordsForDots: RecordEntry[]): void {
		const strings = t();
		const dateCounts = this.host.store.getDateCounts(recordsForDots);
		const todayISO = formatDateISO(new Date());
		const displayedMonthKey = `${this.calYear}-${pad2(this.calMonth)}`;

		const cal = parent.createDiv({ cls: "card-calendar" });
		const nav = cal.createDiv({ cls: "card-cal-nav" });

		const isMonthActive = !this.selectedDay && this.selectedMonth === displayedMonthKey;
		const titleBtn = nav.createEl("button", {
			cls: `card-cal-title-btn ${isMonthActive ? "is-active" : ""}`,
			text: strings.monthFormat(this.calYear, this.calMonth),
			attr: { type: "button", title: strings.monthFilterHint },
		});
		titleBtn.addEventListener("click", () => {
			this.selectedDay = "";
			this.selectedMonth = isMonthActive ? "" : displayedMonthKey;
			this.render();
		});

		const navControls = nav.createDiv({ cls: "card-cal-controls" });

		const prevBtn = navControls.createEl("button", {
			cls: "card-cal-nav-btn",
			attr: { type: "button" },
		});
		setIcon(prevBtn, "chevron-left");
		prevBtn.addEventListener("click", () => {
			if (this.calMonth === 1) {
				this.calMonth = 12;
				this.calYear -= 1;
			} else {
				this.calMonth -= 1;
			}
			if (this.selectedMonth) {
				this.selectedMonth = `${this.calYear}-${pad2(this.calMonth)}`;
			}
			this.render();
		});

		const todayBtn = navControls.createEl("button", {
			cls: "card-cal-today-btn",
			text: strings.today,
			attr: { type: "button" },
		});
		todayBtn.addEventListener("click", () => {
			const now = new Date();
			this.calYear = now.getFullYear();
			this.calMonth = now.getMonth() + 1;
			this.selectedMonth = "";
			this.selectedDay = this.selectedDay === todayISO ? "" : todayISO;
			this.render();
		});

		const nextBtn = navControls.createEl("button", {
			cls: "card-cal-nav-btn",
			attr: { type: "button" },
		});
		setIcon(nextBtn, "chevron-right");
		nextBtn.addEventListener("click", () => {
			if (this.calMonth === 12) {
				this.calMonth = 1;
				this.calYear += 1;
			} else {
				this.calMonth += 1;
			}
			if (this.selectedMonth) {
				this.selectedMonth = `${this.calYear}-${pad2(this.calMonth)}`;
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
			this.selectedMonth = isMonthActive ? "" : displayedMonthKey;
			this.render();
		});
	}

	// =========================================================================
	// TAB 2: TOPICS (Browse by Tag — Split Layout matching Relations)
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

		const layout = root.createDiv({ cls: "card-rel-split card-topics-split" });

		// Left column (horizontal pill strip on mobile, sidebar list on desktop)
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

		const chosen =
			topics.find((tp) => tp.tag === this.activeTopic) ??
			topics[0] ??
			allTopics.find((tp) => tp.tag === this.activeTopic) ??
			allTopics[0];
		if (chosen) {
			this.activeTopic = chosen.tag;
		}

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

		// Compact date + source filters inside the topic pane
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

		const filtered = this.filterRecords(this.host.store.getRecords(), {
			datePreset: this.topicDatePreset,
			tags: new Set([chosen.tag]),
			tagMode: "and",
			source: this.topicSource,
			query: "",
		});

		detailCol.createDiv({ cls: "card-summary-bar", text: strings.recordCount(filtered.length) });
		if (filtered.length === 0) {
			this.renderEmptyState(detailCol, strings.emptyTimeline, "");
		} else {
			this.renderGroupedCardStream(detailCol, filtered);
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
		this.renderGroupedCardStream(detailCol, recs, true);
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
		fromRelationsContext = false
	): void {
		const stream = parent.createDiv({ cls: "card-stream" });

		let currentDate = "";
		let currentGroup: HTMLElement | null = null;

		for (const rec of records) {
			if (rec.date !== currentDate) {
				currentDate = rec.date;
				const section = stream.createDiv({ cls: "card-day-group" });
				section.createDiv({ cls: "card-day-heading", text: currentDate });
				currentGroup = section.createDiv({ cls: "card-day-cards" });
			}
			if (currentGroup) {
				this.renderRecordCard(currentGroup, rec, fromRelationsContext);
			}
		}
	}

	private renderRecordCard(
		parent: HTMLElement,
		rec: RecordEntry,
		fromRelationsContext: boolean
	): void {
		const strings = t();
		const settings = this.host.getSettings();
		const card = parent.createDiv({ cls: "card-item" });

		// Card top meta
		const meta = card.createDiv({ cls: "card-item-meta" });

		if (rec.source) {
			const srcOpt = settings.sources.find((s) => s.label === rec.source);
			const badge = meta.createSpan({ cls: "card-source-badge" });
			const dot = badge.createSpan({ cls: "card-dot" });
			dot.setCssProps({ "--card-dot-color": srcOpt?.color ?? "#64748b" });
			badge.createSpan({ text: rec.source });
		}

		const timePart = rec.created.split(" ")[1];
		if (timePart && timePart !== "00:00") {
			meta.createSpan({ cls: "card-item-time", text: timePart });
		}

		const tagSpan = meta.createDiv({ cls: "card-item-tags" });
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

		const relBtn = meta.createEl("button", {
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
			main.createDiv({ cls: "card-item-title", text: rec.displayTitle });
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
