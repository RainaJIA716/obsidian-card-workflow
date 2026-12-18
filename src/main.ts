import { MarkdownView, Plugin, TFile } from "obsidian";
import { RecordHeaderController } from "./header-bar";
import { t } from "./i18n";
import { CardIndexStore } from "./index-store";
import { RecordManager } from "./record-manager";
import { CardSettingTab } from "./settings";
import {
	DEFAULT_SETTINGS,
	VIEW_TYPE_WORKBENCH,
	type CardSettings,
	type WorkbenchJumpTarget,
} from "./types";
import { CardWorkbenchView } from "./workbench-view";

export default class CardWorkflowPlugin extends Plugin {
	settings: CardSettings = { ...DEFAULT_SETTINGS };
	store!: CardIndexStore;
	manager!: RecordManager;
	headerBar!: RecordHeaderController;

	private lastActiveFile: TFile | null = null;
	private viewActionMap = new WeakMap<MarkdownView, HTMLElement>();

	async onload(): Promise<void> {
		await this.loadSettings();

		this.store = new CardIndexStore(this.app, () => this.settings);
		this.manager = new RecordManager(this.app, () => this.settings);
		this.headerBar = new RecordHeaderController({
			app: this.app,
			getSettings: () => this.settings,
			store: this.store,
			manager: this.manager,
			openWorkbench: (target) => this.openWorkbench(target),
		});

		// Register Workbench ItemView
		this.registerView(VIEW_TYPE_WORKBENCH, (leaf) => {
			return new CardWorkbenchView(leaf, {
				getSettings: () => this.settings,
				saveSettings: () => this.saveSettings(),
				store: this.store,
				manager: this.manager,
			});
		});

		const strings = t();

		// Ribbon icons (appear on both Desktop sidebar & Mobile quick drawer)
		this.addRibbonIcon("pen-line", strings.cmdNewRecord, () => {
			void this.manager.createNewRecord();
		});
		this.addRibbonIcon("layers", strings.cmdOpenWorkbench, () => {
			void this.openWorkbench();
		});

		// Commands (usable via hotkeys & Mobile Toolbar!)
		this.addCommand({
			id: "new-record",
			name: strings.cmdNewRecord,
			icon: "pen-line",
			callback: () => {
				void this.manager.createNewRecord();
			},
		});

		this.addCommand({
			id: "open-workbench",
			name: strings.cmdOpenWorkbench,
			icon: "layers",
			callback: () => {
				void this.openWorkbench();
			},
		});

		this.addCommand({
			id: "convert-to-record",
			name: strings.cmdConvertToRecord,
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file) return false;
				if (!checking) {
					void this.manager.convertFileToRecord(file).then(() => {
						this.store.refreshFile(file);
						this.headerBar.syncAllLeaves();
					});
				}
				return true;
			},
		});

		this.addCommand({
			id: "open-current-relations",
			name: strings.cmdOpenRelations,
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file) return false;
				if (!checking) {
					void this.openWorkbench({
						tab: "relations",
						relationsSubTab: "docs",
						docPath: file.path,
					});
				}
				return true;
			},
		});

		this.addSettingTab(new CardSettingTab(this.app, this));

		// Initialize index & event listeners once layout is ready
		this.app.workspace.onLayoutReady(() => {
			this.store.rebuild();
			this.headerBar.syncAllLeaves();
			this.syncMarkdownActions();

			this.lastActiveFile = this.app.workspace.getActiveFile();
			if (this.lastActiveFile) {
				this.manager.trackNativeUntitledIfApplicable(this.lastActiveFile);
			}

			this.registerEvent(
				this.app.metadataCache.on("changed", (file) => {
					this.store.refreshFile(file);
					this.headerBar.syncAllLeaves();
				})
			);

			this.registerEvent(
				this.app.vault.on("create", (f) => {
					if (f instanceof TFile && f.extension === "md") {
						this.manager.trackNativeUntitledIfApplicable(f);
						this.store.refreshFile(f);
					}
				})
			);

			this.registerEvent(
				this.app.vault.on("delete", (f) => {
					this.store.removePath(f.path);
				})
			);

			this.registerEvent(
				this.app.vault.on("rename", (f, oldPath) => {
					if (f instanceof TFile && f.extension === "md") {
						this.manager.markManuallyRenamed(oldPath, f.path);
						this.store.handleRename(f, oldPath);
						this.headerBar.syncAllLeaves();
					}
				})
			);

			this.registerEvent(
				this.app.vault.on("modify", (f) => {
					if (f instanceof TFile && f.extension === "md") {
						this.store.refreshFile(f);
					}
				})
			);

			// On mobile/desktop, also finalize Scheme B auto-naming when the app goes to background
			const doc = this.app.workspace.containerEl.ownerDocument;
			this.registerDomEvent(doc, "visibilitychange", () => {
				if (doc.hidden && this.lastActiveFile) {
					void this.manager.maybeAutoRename(this.lastActiveFile, true);
				}
			});

			this.registerEvent(
				this.app.workspace.on("active-leaf-change", () => {
					const nextFile = this.app.workspace.getActiveFile();
					const prevFile = this.lastActiveFile;
					this.lastActiveFile = nextFile;

					if (prevFile && prevFile.path !== nextFile?.path) {
						void this.manager.handleLeaveFile(prevFile);
					}
					this.headerBar.syncAllLeaves();
					this.syncMarkdownActions();
				})
			);

			this.registerEvent(
				this.app.workspace.on("layout-change", () => {
					this.headerBar.syncAllLeaves();
					this.syncMarkdownActions();
				})
			);

			this.registerEvent(
				this.app.workspace.on("file-open", () => {
					this.headerBar.syncAllLeaves();
					this.syncMarkdownActions();
				})
			);

			if (this.settings.openWorkbenchOnStartup) {
				window.setTimeout(() => {
					void this.openWorkbench();
				}, 100);
			} else if (this.settings.pinWorkbench) {
				const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_WORKBENCH);
				for (const leaf of existing) {
					leaf.setPinned(true);
				}
			}
		});
	}

	onunload(): void {
		this.store.dispose();
		this.manager.dispose();
		this.headerBar.cleanupAllLeaves();

		// Clean up added header action buttons across all windows/leaves
		const leaves = this.app.workspace.getLeavesOfType("markdown");
		for (const leaf of leaves) {
			if (leaf.view instanceof MarkdownView) {
				const btn = this.viewActionMap.get(leaf.view);
				if (btn) {
					btn.remove();
					this.viewActionMap.delete(leaf.view);
				}
			}
		}
	}

	private syncMarkdownActions(): void {
		const strings = t();
		const leaves = this.app.workspace.getLeavesOfType("markdown");
		for (const leaf of leaves) {
			if (!(leaf.view instanceof MarkdownView)) continue;
			if (this.viewActionMap.has(leaf.view)) continue;

			const actionEl = leaf.view.addAction("layers", strings.openWorkbench, () => {
				void this.openWorkbench();
			});
			this.viewActionMap.set(leaf.view, actionEl);
		}
	}

	async openWorkbench(target?: WorkbenchJumpTarget): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_WORKBENCH);
		let leaf = existing[0];
		if (!leaf) {
			const recent = this.app.workspace.getMostRecentLeaf();
			if (recent && recent.view?.getViewType() === "empty") {
				leaf = recent;
			} else {
				leaf = this.app.workspace.getLeaf("tab");
			}
			await leaf.setViewState({ type: VIEW_TYPE_WORKBENCH, active: true });
		}
		if (this.settings.pinWorkbench) {
			leaf.setPinned(true);
		}
		await this.app.workspace.revealLeaf(leaf);
		if (target && leaf.view instanceof CardWorkbenchView) {
			leaf.view.jumpTo(target);
		}
	}

	async loadSettings(): Promise<void> {
		const loaded = (await this.loadData()) as Partial<CardSettings> | null;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded ?? {});
		if (!Array.isArray(this.settings.sources) || this.settings.sources.length === 0) {
			this.settings.sources = DEFAULT_SETTINGS.sources.map((s) => ({ ...s }));
		}
		if (!Array.isArray(this.settings.presetTags)) {
			this.settings.presetTags = [...DEFAULT_SETTINGS.presetTags];
		}
		if (!this.settings.projectSourceMigrated) {
			const hasProjectSource = this.settings.sources.some(
				(s) => s.id === "project" || s.label === "项目" || s.label.toLowerCase() === "project"
			);
			if (!hasProjectSource) {
				this.settings.sources.push({ id: "project", label: "项目", color: "#8b5cf6" });
			}
			this.settings.projectSourceMigrated = true;
			await this.saveData(this.settings);
		}
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		const wbLeaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_WORKBENCH);
		for (const leaf of wbLeaves) {
			leaf.setPinned(this.settings.pinWorkbench);
		}
		this.store.rebuild();
		this.headerBar.syncAllLeaves();
	}
}
