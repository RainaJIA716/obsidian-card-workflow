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
		void this.plugin.saveSettings().then(() => this.refresh());
	}

	private removeSourceEntry(index: number): void {
		const s = this.plugin.settings;
		if (s.sources.length <= 1 || index < 0 || index >= s.sources.length) return;
		const [removed] = s.sources.splice(index, 1);
		if (removed && s.defaultSource === removed.label) {
			s.defaultSource = s.sources[0]?.label ?? "";
		}
		void this.plugin.saveSettings().then(() => this.refresh());
	}

	private reorderSourceEntry(oldIndex: number, newIndex: number): void {
		const s = this.plugin.settings;
		if (
			oldIndex < 0 ||
			oldIndex >= s.sources.length ||
			newIndex < 0 ||
			newIndex >= s.sources.length
		) {
			return;
		}
		const [moved] = s.sources.splice(oldIndex, 1);
		if (!moved) return;
		s.sources.splice(newIndex, 0, moved);
		void this.plugin.saveSettings().then(() => this.refresh());
	}

	private renderSourceSettingRow(setting: Setting, index: number, showOrderAndDelete: boolean): void {
		const s = this.plugin.settings;
		const src = s.sources[index];
		if (!src) return;
		const strings = t();

		setting.setClass("card-settings-source-row");
		setting.infoEl.hide();

		const colorInput = setting.controlEl.createEl("input", {
			cls: "card-color-input",
			attr: { type: "color", value: src.color },
		});
		colorInput.addEventListener("input", () => {
			src.color = colorInput.value;
			void this.plugin.saveSettings();
		});

		setting.addText((text) => {
			text.setValue(src.label);
			text.inputEl.addClass("card-source-name-input");
			text.inputEl.addEventListener("change", () => {
				const prev = src.label;
				const next = text.getValue().trim();
				if (!next) {
					text.setValue(prev);
					return;
				}
				src.label = next;
				if (s.defaultSource === prev) {
					s.defaultSource = next;
				}
				void this.plugin.saveSettings().then(() => this.refresh());
			});
		});

		const isDefault = s.defaultSource === src.label;
		setting.addButton((btn) => {
			btn.setButtonText(isDefault ? strings.isDefaultBadge : strings.setAsDefault);
			if (isDefault) btn.setCta();
			btn.onClick(() => {
				s.defaultSource = src.label;
				void this.plugin.saveSettings().then(() => this.refresh());
			});
		});

		if (showOrderAndDelete) {
			if (index > 0) {
				setting.addButton((btn) =>
					btn
						.setButtonText("↑")
						.setTooltip(strings.moveUp)
						.onClick(() => this.reorderSourceEntry(index, index - 1))
				);
			}
			if (index < s.sources.length - 1) {
				setting.addButton((btn) =>
					btn
						.setButtonText("↓")
						.setTooltip(strings.moveDown)
						.onClick(() => this.reorderSourceEntry(index, index + 1))
				);
			}
			if (s.sources.length > 1) {
				setting.addButton((btn) =>
					btn
						.setButtonText(strings.remove)
						.setClass("mod-warning")
						.onClick(() => this.removeSourceEntry(index))
				);
			}
		}
	}

	/** Declarative settings for Obsidian 1.13+ (searchable in Settings) */
	getSettingDefinitions(): SettingDefinitionItem[] {
		const strings = t();
		const s = this.plugin.settings;

		return [
			{
				name: strings.setRecordsFolder,
				desc: strings.setRecordsFolderDesc,
				render: (setting) => {
					setting.addText((text) =>
						text
							.setPlaceholder("Records")
							.setValue(s.recordsFolder)
							.onChange((val) => {
								s.recordsFolder = val.trim() || "Records";
								void this.plugin.saveSettings();
							})
					);
				},
			},
			{
				name: strings.setPeopleFolder,
				desc: strings.setPeopleFolderDesc,
				render: (setting) => {
					setting.addText((text) =>
						text
							.setPlaceholder("People")
							.setValue(s.peopleFolder)
							.onChange((val) => {
								s.peopleFolder = val.trim() || "People";
								void this.plugin.saveSettings();
							})
					);
				},
			},
			{
				name: strings.setPresetTags,
				desc: strings.setPresetTagsDesc,
				render: (setting) => {
					setting.addText((text) =>
						text
							.setPlaceholder("内容, 商业, 美食, 游戏")
							.setValue(s.presetTags.join(", "))
							.onChange((val) => {
								s.presetTags = val
									.split(/[,，\s]+/)
									.map(normalizeTag)
									.filter(Boolean);
								void this.plugin.saveSettings();
							})
					);
				},
			},
			{
				type: "list",
				heading: strings.setSourcesHeading,
				addItem: {
					name: strings.setAddSource,
					action: () => this.addSourceEntry(),
				},
				onReorder: (oldIndex, newIndex) => this.reorderSourceEntry(oldIndex, newIndex),
				onDelete: (index) => this.removeSourceEntry(index),
				items: s.sources.map((src, i) => ({
					name: src.label,
					render: (setting) => this.renderSourceSettingRow(setting, i, false),
				})),
			},
			{
				name: strings.setAutoRename,
				desc: strings.setAutoRenameDesc,
				render: (setting) => {
					setting.addToggle((toggle) =>
						toggle.setValue(s.autoRenameUntitled).onChange((val) => {
							s.autoRenameUntitled = val;
							void this.plugin.saveSettings();
						})
					);
				},
			},
			{
				name: strings.setAutoRenameChars,
				desc: String(s.autoRenameMaxChars),
				render: (setting) => {
					setting.addSlider((slider) =>
						slider
							.setLimits(8, 30, 1)
							.setValue(s.autoRenameMaxChars)
							.onChange((val) => {
								s.autoRenameMaxChars = val;
								void this.plugin.saveSettings().then(() => this.refresh());
							})
					);
				},
			},
			{
				name: strings.setAutoMove,
				desc: strings.setAutoMoveDesc,
				render: (setting) => {
					setting.addToggle((toggle) =>
						toggle.setValue(s.autoMoveOnDateChange).onChange((val) => {
							s.autoMoveOnDateChange = val;
							void this.plugin.saveSettings();
						})
					);
				},
			},
			{
				name: strings.setAutoCleanup,
				desc: strings.setAutoCleanupDesc,
				render: (setting) => {
					setting.addToggle((toggle) =>
						toggle.setValue(s.autoCleanupEmptyDraft).onChange((val) => {
							s.autoCleanupEmptyDraft = val;
							void this.plugin.saveSettings();
						})
					);
				},
			},
			{
				name: strings.setHideNativeProps,
				desc: strings.setHideNativePropsDesc,
				render: (setting) => {
					setting.addToggle((toggle) =>
						toggle.setValue(s.hideNativeProperties).onChange((val) => {
							s.hideNativeProperties = val;
							void this.plugin.saveSettings();
						})
					);
				},
			},
			{
				name: strings.setOpenOnStartup,
				desc: strings.setOpenOnStartupDesc,
				render: (setting) => {
					setting.addToggle((toggle) =>
						toggle.setValue(s.openWorkbenchOnStartup).onChange((val) => {
							s.openWorkbenchOnStartup = val;
							void this.plugin.saveSettings();
						})
					);
				},
			},
			{
				name: strings.setPinWorkbench,
				desc: strings.setPinWorkbenchDesc,
				render: (setting) => {
					setting.addToggle((toggle) =>
						toggle.setValue(s.pinWorkbench).onChange((val) => {
							s.pinWorkbench = val;
							void this.plugin.saveSettings();
						})
					);
				},
			},
		];
	}

	/** Legacy fallback for Obsidian < 1.13 */
	display(): void {
		const { containerEl } = this;
		const strings = t();
		const s = this.plugin.settings;
		containerEl.empty();

		new Setting(containerEl).setName(strings.settingsHeading).setHeading();

		new Setting(containerEl)
			.setName(strings.setRecordsFolder)
			.setDesc(strings.setRecordsFolderDesc)
			.addText((text) =>
				text
					.setPlaceholder("Records")
					.setValue(s.recordsFolder)
					.onChange((val) => {
						s.recordsFolder = val.trim() || "Records";
						void this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(strings.setPeopleFolder)
			.setDesc(strings.setPeopleFolderDesc)
			.addText((text) =>
				text
					.setPlaceholder("People")
					.setValue(s.peopleFolder)
					.onChange((val) => {
						s.peopleFolder = val.trim() || "People";
						void this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(strings.setPresetTags)
			.setDesc(strings.setPresetTagsDesc)
			.addText((text) =>
				text
					.setPlaceholder("内容, 商业, 美食, 游戏")
					.setValue(s.presetTags.join(", "))
					.onChange((val) => {
						s.presetTags = val
							.split(/[,，\s]+/)
							.map(normalizeTag)
							.filter(Boolean);
						void this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(strings.setSourcesHeading)
			.setDesc(strings.setSourcesDesc)
			.setHeading();

		s.sources.forEach((_, idx) => {
			this.renderSourceSettingRow(new Setting(containerEl), idx, true);
		});

		new Setting(containerEl).addButton((btn) =>
			btn
				.setButtonText(strings.setAddSource)
				.setCta()
				.onClick(() => this.addSourceEntry())
		);

		new Setting(containerEl)
			.setName(strings.setAutoRename)
			.setDesc(strings.setAutoRenameDesc)
			.addToggle((toggle) =>
				toggle.setValue(s.autoRenameUntitled).onChange((val) => {
					s.autoRenameUntitled = val;
					void this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName(strings.setAutoRenameChars)
			.setDesc(String(s.autoRenameMaxChars))
			.addSlider((slider) =>
				slider
					.setLimits(8, 30, 1)
					.setValue(s.autoRenameMaxChars)
					.onChange((val) => {
						s.autoRenameMaxChars = val;
						void this.plugin.saveSettings().then(() => this.refresh());
					})
			);

		new Setting(containerEl)
			.setName(strings.setAutoMove)
			.setDesc(strings.setAutoMoveDesc)
			.addToggle((toggle) =>
				toggle.setValue(s.autoMoveOnDateChange).onChange((val) => {
					s.autoMoveOnDateChange = val;
					void this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName(strings.setAutoCleanup)
			.setDesc(strings.setAutoCleanupDesc)
			.addToggle((toggle) =>
				toggle.setValue(s.autoCleanupEmptyDraft).onChange((val) => {
					s.autoCleanupEmptyDraft = val;
					void this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName(strings.setHideNativeProps)
			.setDesc(strings.setHideNativePropsDesc)
			.addToggle((toggle) =>
				toggle.setValue(s.hideNativeProperties).onChange((val) => {
					s.hideNativeProperties = val;
					void this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName(strings.setOpenOnStartup)
			.setDesc(strings.setOpenOnStartupDesc)
			.addToggle((toggle) =>
				toggle.setValue(s.openWorkbenchOnStartup).onChange((val) => {
					s.openWorkbenchOnStartup = val;
					void this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName(strings.setPinWorkbench)
			.setDesc(strings.setPinWorkbenchDesc)
			.addToggle((toggle) =>
				toggle.setValue(s.pinWorkbench).onChange((val) => {
					s.pinWorkbench = val;
					void this.plugin.saveSettings();
				})
			);
	}
}
