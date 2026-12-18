import {
	PluginSettingTab,
	Setting,
	requireApiVersion,
	type App,
	type Plugin,
	type SettingDefinitionItem,
} from "obsidian";
import { t } from "./i18n";
import type { CardSettings } from "./types";
import { generateId, normalizeTag } from "./utils";

export interface SettingsHost extends Plugin {
	settings: CardSettings;
	saveSettings: () => Promise<void>;
}

const PRESET_COLORS = [
	"#3b82f6",
	"#f59e0b",
	"#10b981",
	"#8b5cf6",
	"#ec4899",
	"#06b6d4",
	"#ef4444",
	"#64748b",
];

/** One plain setting row, shared by the declarative (1.13+) and legacy renderers. */
interface RowSpec {
	name: string;
	desc?: string;
	visible?: () => boolean;
	render: (setting: Setting) => void;
}

type BoolKey = {
	[K in keyof CardSettings]: CardSettings[K] extends boolean ? K : never;
}[keyof CardSettings];

export class CardSettingTab extends PluginSettingTab {
	private plugin: SettingsHost;

	constructor(app: App, plugin: SettingsHost) {
		super(app, plugin);
		this.plugin = plugin;
	}

	private refresh(): void {
		if (requireApiVersion("1.13.0")) {
			this.update();
		} else {
			this.display();
		}
	}

	private save(rerender = false): void {
		void this.plugin.saveSettings().then(() => {
			if (rerender) this.refresh();
		});
	}

	// ---------- Source list mutations ----------

	private addSourceEntry(): void {
		const s = this.plugin.settings;
		const nextColor = PRESET_COLORS[s.sources.length % PRESET_COLORS.length];
		const base = t().setAddSource;
		let label = base;
		let idx = 2;
		while (s.sources.some((x) => x.label === label)) {
			label = `${base} ${idx}`;
			idx += 1;
		}
		s.sources.push({ id: generateId(), label, color: nextColor });
		this.save(true);
	}

	private removeSourceEntry(index: number): void {
		const s = this.plugin.settings;
		if (s.sources.length <= 1 || index < 0 || index >= s.sources.length) return;
		const [removed] = s.sources.splice(index, 1);
		if (removed && s.defaultSource === removed.label) {
			s.defaultSource = s.sources[0]?.label ?? "";
		}
		this.save(true);
	}

	private reorderSourceEntry(oldIndex: number, newIndex: number): void {
		const s = this.plugin.settings;
		const n = s.sources.length;
		if (oldIndex < 0 || oldIndex >= n || newIndex < 0 || newIndex >= n) return;
		const [moved] = s.sources.splice(oldIndex, 1);
		if (!moved) return;
		s.sources.splice(newIndex, 0, moved);
		this.save(true);
	}

	/**
	 * A source row: [● color] [name ............] [默认 / 设为默认]
	 * On 1.13+ the list framework adds the drag handle and delete button;
	 * the legacy renderer appends compact icon buttons instead.
	 */
	private renderSourceRow(setting: Setting, index: number, legacyControls: boolean): void {
		const s = this.plugin.settings;
		const src = s.sources[index];
		if (!src) return;
		const strings = t();

		setting.setClass("card-settings-source-row");
		setting.infoEl.hide();

		// Native color inputs render as ovals in Obsidian; use a round dot with a hidden input inside.
		const dot = setting.controlEl.createEl("label", { cls: "card-color-dot" });
		dot.style.setProperty("--card-dot-color", src.color);
		const swatch = dot.createEl("input", {
			attr: { type: "color", value: src.color, "aria-label": src.label },
		});
		swatch.addEventListener("input", () => {
			src.color = swatch.value;
			dot.style.setProperty("--card-dot-color", src.color);
			this.save();
		});

		setting.addText((text) => {
			text.setValue(src.label).setPlaceholder(strings.setSourceNamePlaceholder);
			text.inputEl.addClass("card-source-name-input");
			text.inputEl.addEventListener("change", () => {
				const prev = src.label;
				const next = text.getValue().trim();
				if (!next || (next !== prev && s.sources.some((x) => x.label === next))) {
					text.setValue(prev);
					return;
				}
				src.label = next;
				if (s.defaultSource === prev) s.defaultSource = next;
				this.save(true);
			});
		});

		const isDefault = s.defaultSource === src.label;
		if (isDefault) {
			setting.controlEl.createSpan({
				cls: "card-source-default-badge",
				text: strings.isDefaultBadge,
			});
		} else {
			const btn = setting.controlEl.createEl("button", {
				cls: "card-source-set-default",
				text: strings.setAsDefault,
			});
			btn.addEventListener("click", () => {
				s.defaultSource = src.label;
				this.save(true);
			});
		}

		if (!legacyControls) return;
		const last = s.sources.length - 1;
		setting.addExtraButton((b) =>
			b
				.setIcon("arrow-up")
				.setTooltip(strings.moveUp)
				.setDisabled(index === 0)
				.onClick(() => this.reorderSourceEntry(index, index - 1))
		);
		setting.addExtraButton((b) =>
			b
				.setIcon("arrow-down")
				.setTooltip(strings.moveDown)
				.setDisabled(index === last)
				.onClick(() => this.reorderSourceEntry(index, index + 1))
		);
		setting.addExtraButton((b) =>
			b
				.setIcon("trash-2")
				.setTooltip(strings.remove)
				.setDisabled(s.sources.length <= 1)
				.onClick(() => this.removeSourceEntry(index))
		);
	}

	// ---------- Row specs ----------

	private toggleRow(name: string, desc: string, key: BoolKey, rerender = false): RowSpec {
		const s = this.plugin.settings;
		return {
			name,
			desc,
			render: (setting) =>
				setting.addToggle((toggle) =>
					toggle.setValue(s[key]).onChange((val) => {
						s[key] = val;
						this.save(rerender);
					})
				),
		};
	}

	private storageRows(): RowSpec[] {
		const strings = t();
		const s = this.plugin.settings;
		return [
			{
				name: strings.setRecordsFolder,
				desc: strings.setRecordsFolderDesc,
				render: (setting) =>
					setting.addText((text) =>
						text
							.setPlaceholder("Records")
							.setValue(s.recordsFolder)
							.onChange((val) => {
								s.recordsFolder = val.trim().replace(/^\/+|\/+$/g, "") || "Records";
								this.save();
							})
					),
			},
			{
				name: strings.setPeopleFolder,
				desc: strings.setPeopleFolderDesc,
				render: (setting) =>
					setting.addText((text) =>
						text
							.setPlaceholder("People")
							.setValue(s.peopleFolder)
							.onChange((val) => {
								s.peopleFolder = val.trim().replace(/^\/+|\/+$/g, "") || "People";
								this.save();
							})
					),
			},
		];
	}

	private taggingRows(): RowSpec[] {
		const strings = t();
		const s = this.plugin.settings;
		return [
			{
				name: strings.setPresetTags,
				desc: strings.setPresetTagsDesc,
				render: (setting) => {
					setting.setClass("card-settings-wide-input");
					setting.addText((text) =>
						text
							.setPlaceholder("内容, 商业, 美食, 游戏")
							.setValue(s.presetTags.join(", "))
							.onChange((val) => {
								s.presetTags = Array.from(
									new Set(val.split(/[,，\s]+/).map(normalizeTag).filter(Boolean))
								);
								this.save();
							})
					);
				},
			},
		];
	}

	private automationRows(): RowSpec[] {
		const strings = t();
		const s = this.plugin.settings;
		return [
			this.toggleRow(strings.setAutoRename, strings.setAutoRenameDesc, "autoRenameUntitled", true),
			{
				name: strings.setAutoRenameChars,
				desc: strings.setAutoRenameCharsDesc(s.autoRenameMaxChars),
				visible: () => s.autoRenameUntitled,
				render: (setting) => {
					setting.setClass("card-settings-sub-row");
					setting.addSlider((slider) =>
						slider
							.setLimits(8, 30, 1)
							.setValue(s.autoRenameMaxChars)
							.setDynamicTooltip()
							.onChange((val) => {
								s.autoRenameMaxChars = val;
								setting.setDesc(strings.setAutoRenameCharsDesc(val));
								this.save();
							})
					);
				},
			},
			this.toggleRow(strings.setAutoMove, strings.setAutoMoveDesc, "autoMoveOnDateChange"),
			this.toggleRow(strings.setAutoCleanup, strings.setAutoCleanupDesc, "autoCleanupEmptyDraft"),
		];
	}

	private interfaceRows(): RowSpec[] {
		const strings = t();
		return [
			this.toggleRow(strings.setHideNativeProps, strings.setHideNativePropsDesc, "hideNativeProperties"),
			this.toggleRow(strings.setOpenOnStartup, strings.setOpenOnStartupDesc, "openWorkbenchOnStartup"),
			this.toggleRow(strings.setPinWorkbench, strings.setPinWorkbenchDesc, "pinWorkbench"),
		];
	}

	private sections(): { heading: string; rows: RowSpec[] }[] {
		const strings = t();
		return [
			{ heading: strings.grpStorage, rows: this.storageRows() },
			{ heading: strings.grpTagging, rows: this.taggingRows() },
			{ heading: strings.grpAutomation, rows: this.automationRows() },
			{ heading: strings.grpInterface, rows: this.interfaceRows() },
		];
	}

	// ---------- Obsidian 1.13+ (declarative, searchable) ----------

	getSettingDefinitions(): SettingDefinitionItem[] {
		const strings = t();
		const s = this.plugin.settings;
		const [storage, ...rest] = this.sections();
		const toGroup = (sec: { heading: string; rows: RowSpec[] }): SettingDefinitionItem => ({
			type: "group",
			heading: sec.heading,
			items: sec.rows.map((r) => ({
				name: r.name,
				desc: r.desc,
				visible: r.visible,
				render: r.render,
			})),
		});

		const sourcesList: SettingDefinitionItem = {
			type: "list",
			id: "card-sources",
			heading: strings.setSourcesHeading,
			cls: "card-settings-sources-list",
			emptyState: strings.setSourcesEmpty,
			extraButtons: [
				(b) => b.setIcon("info").setTooltip(strings.setSourcesDesc),
			],
			addItem: {
				name: strings.setAddSource,
				action: () => this.addSourceEntry(),
			},
			onReorder: (oldIndex, newIndex) => this.reorderSourceEntry(oldIndex, newIndex),
			onDelete: (index) => this.removeSourceEntry(index),
			items: s.sources.map((src, i) => ({
				id: src.id,
				name: src.label,
				render: (setting: Setting) => this.renderSourceRow(setting, i, false),
			})),
		};

		return [toGroup(storage!), sourcesList, ...rest.map(toGroup)];
	}

	// ---------- Legacy fallback for Obsidian < 1.13 ----------

	display(): void {
		const { containerEl } = this;
		const strings = t();
		const s = this.plugin.settings;
		containerEl.empty();
		containerEl.addClass("card-settings-legacy");

		const renderRows = (rows: RowSpec[]) => {
			for (const row of rows) {
				if (row.visible && !row.visible()) continue;
				const setting = new Setting(containerEl).setName(row.name);
				if (row.desc) setting.setDesc(row.desc);
				row.render(setting);
			}
		};

		const [storage, ...rest] = this.sections();

		new Setting(containerEl).setName(storage!.heading).setHeading();
		renderRows(storage!.rows);

		new Setting(containerEl)
			.setName(strings.setSourcesHeading)
			.setDesc(strings.setSourcesDesc)
			.setHeading()
			.addExtraButton((b) =>
				b.setIcon("plus").setTooltip(strings.setAddSource).onClick(() => this.addSourceEntry())
			);
		s.sources.forEach((_, idx) => this.renderSourceRow(new Setting(containerEl), idx, true));

		for (const sec of rest) {
			new Setting(containerEl).setName(sec.heading).setHeading();
			renderRows(sec.rows);
		}
	}
}
