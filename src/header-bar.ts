import { MarkdownView, Platform, TFile, setIcon, type App } from "obsidian";
import { t } from "./i18n";
import type { CardIndexStore } from "./index-store";
import type { RecordManager } from "./record-manager";
import type { CardSettings, RecordEntry, WorkbenchJumpTarget } from "./types";
import {
	extractLinkTarget,
	formatDateISO,
	getYesterdayISO,
	isValidISODate,
	normalizeStringArray,
	normalizeTag,
	toWikilink,
} from "./utils";

export interface HeaderBarHost {
	app: App;
	getSettings: () => CardSettings;
	store: CardIndexStore;
	manager: RecordManager;
	openWorkbench: (target?: WorkbenchJumpTarget) => Promise<void>;
}

type ActivePicker = "tag" | "person" | null;

interface MountedHeader {
	el: HTMLElement;
	filePath: string;
	collapsed: boolean;
	showRawProps: boolean;
	openPicker: ActivePicker;
	pickerQuery: string;
	outsideHandler: ((ev: Event) => void) | null;
}

export class RecordHeaderController {
	private host: HeaderBarHost;
	private mounted = new WeakMap<MarkdownView, MountedHeader>();

	constructor(host: HeaderBarHost) {
		this.host = host;
	}

	syncAllLeaves(): void {
		const leaves = this.host.app.workspace.getLeavesOfType("markdown");
		for (const leaf of leaves) {
			if (leaf.view instanceof MarkdownView) {
				this.syncView(leaf.view);
			}
		}
	}

	syncView(view: MarkdownView, forceRender = false): void {
		const file = view.file;
		if (!file) {
			this.unmountView(view);
			return;
		}
		const entry = this.host.store.getEntry(file.path);
		if (!entry || !entry.isRecord) {
			this.unmountView(view);
			return;
		}

		const contentEl = view.contentEl;
		const settings = this.host.getSettings();
		const isMobile = Platform.isMobile;

		// On mobile, mount inside Obsidian's native scroll sizer (.cm-sizer / .markdown-preview-sizer)
		// so it automatically clears iOS Dynamic Island & floating buttons and scrolls naturally with the note.
		// On desktop, keep it pinned cleanly at the top of .view-content.
		let mountTarget: HTMLElement | null = contentEl;
		if (isMobile) {
			const isPreview = view.getMode() === "preview";
			mountTarget = isPreview
				? contentEl.querySelector<HTMLElement>(".markdown-reading-view .markdown-preview-sizer")
				: contentEl.querySelector<HTMLElement>(".markdown-source-view .cm-sizer");
			if (!mountTarget) {
				window.setTimeout(() => this.syncView(view, forceRender), 80);
				return;
			}
		}

		let state = this.mounted.get(view);

		if (!state || !state.el.isConnected) {
			const headerEl = mountTarget.createDiv({
				cls: isMobile ? "card-note-header is-mobile-inline" : "card-note-header",
			});
			mountTarget.prepend(headerEl);

			// Prevent taps/typing inside the header from bubbling into CodeMirror when mounted inside .cm-sizer
			const stopBubble = (ev: Event) => ev.stopPropagation();
			headerEl.addEventListener("mousedown", stopBubble);
			headerEl.addEventListener("pointerdown", stopBubble);
			headerEl.addEventListener("click", stopBubble);
			headerEl.addEventListener("keydown", stopBubble);
			state = {
				el: headerEl,
				filePath: file.path,
				collapsed: false,
				showRawProps: false,
				openPicker: null,
				pickerQuery: "",
				outsideHandler: null,
			};

			// Close open tag/person picker when user taps outside the header (e.g. starts typing in body)
			const doc = contentEl.ownerDocument;
			const onOutside = (ev: Event) => {
				if (!state || !state.openPicker) return;
				const target = ev.target as Node | null;
				if (target && state.el.contains(target)) return;
				state.openPicker = null;
				state.pickerQuery = "";
				this.syncView(view, true);
			};
			doc.addEventListener("pointerdown", onOutside, true);
			state.outsideHandler = onOutside;

			this.mounted.set(view, state);
		} else {
			if (state.el.parentElement !== mountTarget) {
				mountTarget.prepend(state.el);
			}
			if (state.filePath !== file.path) {
				state.filePath = file.path;
				state.showRawProps = false;
				state.openPicker = null;
				state.pickerQuery = "";
			}
		}

		contentEl.classList.add("card-record-note");
		if (!isMobile) {
			contentEl.classList.add("card-is-record");
		} else {
			contentEl.classList.remove("card-is-record");
		}
		contentEl.classList.toggle(
			"card-hide-raw-props",
			settings.hideNativeProperties && !state.showRawProps
		);

		// Avoid clobbering an active text input while the user still has unsubmitted text typed
		if (!forceRender) {
			const activeEl = contentEl.ownerDocument.activeElement;
			if (
				activeEl &&
				activeEl.tagName === "INPUT" &&
				state.el.contains(activeEl) &&
				(activeEl as HTMLInputElement).type === "text" &&
				(activeEl as HTMLInputElement).value.trim().length > 0
			) {
				return;
			}
		}

		this.renderHeader(view, file, entry, state);
	}

	unmountView(view: MarkdownView): void {
		const state = this.mounted.get(view);
		if (state) {
			if (state.outsideHandler) {
				view.contentEl.ownerDocument.removeEventListener(
					"pointerdown",
					state.outsideHandler,
					true
				);
			}
			state.el.remove();
			this.mounted.delete(view);
		}
		view.contentEl.classList.remove("card-record-note", "card-is-record", "card-hide-raw-props");
	}

	cleanupAllLeaves(): void {
		const leaves = this.host.app.workspace.getLeavesOfType("markdown");
		for (const leaf of leaves) {
			if (leaf.view instanceof MarkdownView) {
				this.unmountView(leaf.view);
			}
		}
	}

	private renderHeader(
		view: MarkdownView,
		file: TFile,
		entry: RecordEntry,
		state: MountedHeader
	): void {
		const strings = t();
		const settings = this.host.getSettings();
		const container = state.el;
		container.empty();
		container.classList.toggle("is-collapsed", state.collapsed);
		const inner = container.createDiv({ cls: "card-hb-inner" });

		// ---- Row 1: Single-line Primary Bar (Source + Date + Right Icons) ----
		const primaryRow = inner.createDiv({ cls: "card-hb-row card-hb-primary" });
		const leftCluster = primaryRow.createDiv({ cls: "card-hb-left-cluster" });

		// Source pills
		const sourceGroup = leftCluster.createDiv({ cls: "card-hb-sources" });
		for (const opt of settings.sources) {
			const isActive = entry.source === opt.label;
			const pill = sourceGroup.createEl("button", {
				cls: `card-pill card-source-pill ${isActive ? "is-active" : ""}`,
				attr: { type: "button" },
			});
			const dot = pill.createSpan({ cls: "card-dot" });
			dot.setCssProps({ "--card-dot-color": opt.color });
			pill.createSpan({ text: opt.label });
			pill.addEventListener("click", () => {
				if (entry.source === opt.label) return;
				this.host.store.patchEntry(file.path, { source: opt.label });
				this.syncView(view, true);
				void this.host.manager.updateFrontmatter(file, (fm) => {
					fm.source = opt.label;
				});
			});
		}

		// Date picker (+ desktop-only quick Yesterday/Today buttons)
		const dateGroup = leftCluster.createDiv({ cls: "card-hb-date" });
		const dateInput = dateGroup.createEl("input", {
			cls: "card-date-input",
			attr: { type: "date", value: entry.date, "aria-label": strings.dateLabel },
		});
		dateInput.addEventListener("change", () => {
			const nextDate = dateInput.value.trim();
			if (!isValidISODate(nextDate) || nextDate === entry.date) return;
			this.host.store.patchEntry(file.path, { date: nextDate });
			this.syncView(view, true);
			void this.host.manager.updateFrontmatter(file, (fm) => {
				fm.date = nextDate;
			});
		});

		const todayISO = formatDateISO(new Date());
		const yesterdayISO = getYesterdayISO();
		if (entry.date !== todayISO) {
			const todayBtn = dateGroup.createEl("button", {
				cls: "card-mini-btn card-desktop-only",
				text: strings.today,
				attr: { type: "button" },
			});
			todayBtn.addEventListener("click", () => {
				this.host.store.patchEntry(file.path, { date: todayISO });
				this.syncView(view, true);
				void this.host.manager.updateFrontmatter(file, (fm) => {
					fm.date = todayISO;
				});
			});
		}
		if (entry.date !== yesterdayISO) {
			const yestBtn = dateGroup.createEl("button", {
				cls: "card-mini-btn card-desktop-only",
				text: strings.yesterday,
				attr: { type: "button" },
			});
			yestBtn.addEventListener("click", () => {
				this.host.store.patchEntry(file.path, { date: yesterdayISO });
				this.syncView(view, true);
				void this.host.manager.updateFrontmatter(file, (fm) => {
					fm.date = yesterdayISO;
				});
			});
		}

		// Right utility icons (kept compact on the same line!)
		const actions = primaryRow.createDiv({ cls: "card-hb-actions" });

		const relBtn = actions.createEl("button", {
			cls: "card-icon-btn",
			attr: { type: "button", "aria-label": strings.viewRelations, title: strings.viewRelations },
		});
		setIcon(relBtn, "git-fork");
		relBtn.createSpan({ cls: "card-btn-label", text: strings.viewRelations });
		relBtn.addEventListener("click", () => {
			void this.host.openWorkbench({
				tab: "relations",
				relationsSubTab: "docs",
				docPath: file.path,
			});
		});

		if (settings.hideNativeProperties) {
			const rawBtn = actions.createEl("button", {
				cls: `card-icon-btn ${state.showRawProps ? "is-active" : ""}`,
				attr: {
					type: "button",
					"aria-label": state.showRawProps ? strings.hideRawProps : strings.showRawProps,
					title: state.showRawProps ? strings.hideRawProps : strings.showRawProps,
				},
			});
			setIcon(rawBtn, "sliders-horizontal");
			rawBtn.addEventListener("click", () => {
				state.showRawProps = !state.showRawProps;
				this.syncView(view, true);
			});
		}

		const collapseBtn = actions.createEl("button", {
			cls: "card-icon-btn",
			attr: {
				type: "button",
				"aria-label": state.collapsed ? strings.expandMeta : strings.collapseMeta,
				title: state.collapsed ? strings.expandMeta : strings.collapseMeta,
			},
		});
		setIcon(collapseBtn, state.collapsed ? "chevron-down" : "chevron-up");
		collapseBtn.addEventListener("click", () => {
			state.collapsed = !state.collapsed;
			if (state.collapsed) {
				state.openPicker = null;
				state.pickerQuery = "";
			}
			this.syncView(view, true);
		});

		if (state.collapsed) return;

		// ---- Row 2: Unified Compact Chips Bar (Tags + People + Lightweight "+ 标签" / "+ 人物" Triggers) ----
		const metaRow = inner.createDiv({ cls: "card-hb-row card-hb-meta-line" });

		for (const tag of entry.tags) {
			const chip = metaRow.createSpan({ cls: "card-chip card-chip-tag" });
			const labelBtn = chip.createSpan({ cls: "card-chip-text", text: `#${tag}` });
			labelBtn.addEventListener("click", () => {
				void this.host.openWorkbench({ tab: "topics", tag });
			});
			const del = chip.createEl("button", {
				cls: "card-chip-del",
				text: "×",
				attr: { type: "button", "aria-label": strings.remove },
			});
			del.addEventListener("click", (ev) => {
				ev.stopPropagation();
				const nextTags = entry.tags.filter((x) => x !== tag);
				this.host.store.patchEntry(file.path, { tags: nextTags });
				this.syncView(view, true);
				void this.host.manager.updateFrontmatter(file, (fm) => {
					const list = normalizeStringArray(fm.tags)
						.map(normalizeTag)
						.filter((x) => x && x !== tag);
					fm.tags = list;
				});
			});
		}

		for (const person of entry.people) {
			const chip = metaRow.createSpan({ cls: "card-chip card-chip-person" });
			const nameEl = chip.createSpan({ cls: "card-chip-text", text: `@${person}` });
			nameEl.addEventListener("click", () => {
				void this.host.openWorkbench({
					tab: "relations",
					relationsSubTab: "people",
					personName: person,
				});
			});
			const del = chip.createEl("button", {
				cls: "card-chip-del",
				text: "×",
				attr: { type: "button", "aria-label": strings.remove },
			});
			del.addEventListener("click", (ev) => {
				ev.stopPropagation();
				const nextPeople = entry.people.filter((p) => p !== person);
				this.host.store.patchEntry(file.path, { people: nextPeople });
				this.syncView(view, true);
				void this.host.manager.updateFrontmatter(file, (fm) => {
					fm.people = normalizeStringArray(fm.people).filter(
						(raw) => extractLinkTarget(raw) !== person
					);
				});
			});
		}

		// Lightweight "+ 标签" and "+ 人物" trigger pills
		const addTagTrigger = metaRow.createEl("button", {
			cls: `card-add-trigger ${state.openPicker === "tag" ? "is-active" : ""}`,
			text: strings.addTagBtn,
			attr: { type: "button" },
		});
		addTagTrigger.addEventListener("click", () => {
			state.openPicker = state.openPicker === "tag" ? null : "tag";
			state.pickerQuery = "";
			this.syncView(view, true);
		});

		const addPersonTrigger = metaRow.createEl("button", {
			cls: `card-add-trigger ${state.openPicker === "person" ? "is-active" : ""}`,
			text: strings.addPersonBtn,
			attr: { type: "button" },
		});
		addPersonTrigger.addEventListener("click", () => {
			state.openPicker = state.openPicker === "person" ? null : "person";
			state.pickerQuery = "";
			this.syncView(view, true);
		});

		// ---- On-Demand Picker Tray (Only shown when "+ 标签" or "+ 人物" is active) ----
		if (state.openPicker === "tag") {
			this.renderPickerTray(view, file, entry, state, inner, "tag");
		} else if (state.openPicker === "person") {
			this.renderPickerTray(view, file, entry, state, inner, "person");
		}
	}

	private renderPickerTray(
		view: MarkdownView,
		file: TFile,
		entry: RecordEntry,
		state: MountedHeader,
		parent: HTMLElement,
		kind: "tag" | "person"
	): void {
		const strings = t();
		const tray = parent.createDiv({ cls: "card-picker-tray" });

		// Input bar + Add + Done
		const inputRow = tray.createDiv({ cls: "card-picker-input-row" });
		const input = inputRow.createEl("input", {
			cls: "card-picker-input",
			attr: {
				type: "text",
				placeholder: kind === "tag" ? strings.addTagPlaceholder : strings.addPersonPlaceholder,
				value: state.pickerQuery,
			},
		});

		const commitTyped = () => {
			const val = input.value.trim();
			if (!val) return;
			state.pickerQuery = "";
			if (kind === "tag") {
				this.addTagToFile(view, file, entry, val);
			} else {
				this.addPersonToFile(view, file, entry, val);
			}
		};

		const addBtn = inputRow.createEl("button", {
			cls: "card-mini-btn card-accent-soft",
			text: strings.addAction,
			attr: { type: "button" },
		});
		addBtn.addEventListener("click", commitTyped);

		const doneBtn = inputRow.createEl("button", {
			cls: "card-mini-btn",
			text: strings.doneAction,
			attr: { type: "button" },
		});
		doneBtn.addEventListener("click", () => {
			state.openPicker = null;
			state.pickerQuery = "";
			this.syncView(view, true);
		});

		// Candidates chip strip (filtered live as you type)
		const chipsWrap = tray.createDiv({ cls: "card-picker-chips" });

		const renderCandidates = (q: string) => {
			chipsWrap.empty();
			const lower = q.trim().toLowerCase();
			if (kind === "tag") {
				const selected = new Set(entry.tags);
				const candidates = this.host.store
					.getAllKnownTags()
					.filter((tg) => !selected.has(tg) && (!lower || tg.toLowerCase().includes(lower)))
					.slice(0, 12);
				for (const tg of candidates) {
					const pill = chipsWrap.createEl("button", {
						cls: "card-quick-chip",
						text: `#${tg}`,
						attr: { type: "button" },
					});
					pill.addEventListener("click", () => {
						state.pickerQuery = "";
						this.addTagToFile(view, file, entry, tg);
					});
				}
			} else {
				const selected = new Set(entry.people);
				const candidates = this.host.store
					.getAllKnownPeopleNames()
					.filter((p) => !selected.has(p) && (!lower || p.toLowerCase().includes(lower)))
					.slice(0, 12);
				for (const p of candidates) {
					const pill = chipsWrap.createEl("button", {
						cls: "card-quick-chip",
						text: `@${p}`,
						attr: { type: "button" },
					});
					pill.addEventListener("click", () => {
						state.pickerQuery = "";
						this.addPersonToFile(view, file, entry, p);
					});
				}
			}
		};

		renderCandidates(state.pickerQuery);

		input.addEventListener("input", () => {
			state.pickerQuery = input.value;
			renderCandidates(input.value);
		});

		input.addEventListener("keydown", (ev) => {
			if (ev.isComposing || ev.key === "Process") return;
			if (ev.key === "Enter") {
				ev.preventDefault();
				commitTyped();
			} else if (ev.key === "Escape") {
				state.openPicker = null;
				state.pickerQuery = "";
				this.syncView(view, true);
			}
		});

		// Focus input on desktop; on mobile let user tap pills first without auto-popping keyboard unless they tap input
		if (!Platform.isMobile) {
			window.setTimeout(() => input.focus(), 20);
		}
	}

	private addTagToFile(view: MarkdownView, file: TFile, entry: RecordEntry, tag: string): void {
		const clean = normalizeTag(tag);
		if (!clean || entry.tags.includes(clean)) return;

		const nextTags = [...entry.tags, clean];
		this.host.store.patchEntry(file.path, { tags: nextTags });
		this.syncView(view, true);

		void this.host.manager
			.updateFrontmatter(file, (fm) => {
				const list = normalizeStringArray(fm.tags).map(normalizeTag).filter(Boolean);
				if (!list.includes(clean)) list.push(clean);
				fm.tags = list;
			})
			.then(() => {
				window.setTimeout(() => {
					this.host.store.refreshFile(file);
					this.syncView(view);
				}, 180);
			});
	}

	private addPersonToFile(
		view: MarkdownView,
		file: TFile,
		entry: RecordEntry,
		person: string
	): void {
		const clean = extractLinkTarget(person);
		if (!clean || entry.people.includes(clean)) return;

		const nextPeople = [...entry.people, clean];
		this.host.store.patchEntry(file.path, { people: nextPeople });
		this.syncView(view, true);

		void this.host.manager
			.updateFrontmatter(file, (fm) => {
				const list = normalizeStringArray(fm.people);
				if (!list.some((x) => extractLinkTarget(x) === clean)) {
					list.push(toWikilink(clean));
				}
				fm.people = list;
			})
			.then(() => {
				window.setTimeout(() => {
					this.host.store.refreshFile(file);
					this.syncView(view);
				}, 180);
			});
	}
}
