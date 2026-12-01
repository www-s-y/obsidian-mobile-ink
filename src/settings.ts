import { App, PluginSettingTab, Setting } from "obsidian";
import type MobileInkPlugin from "./main";

export type MobileInkSettings = {
  allowFingerDrawing: boolean;
  defaultPenWidth: number;
  highlighterWidth: number;
  eraserRadius: number;
  storageFolder: string;
  hasShownHint: boolean;
  enableLookup: boolean;
  toolbarCollapsed: boolean;
  toolbarPosition: "left" | "center" | "right";
  returnToPenAfterLookup: boolean;
};

export const DEFAULT_SETTINGS: MobileInkSettings = {
  allowFingerDrawing: false,
  defaultPenWidth: 2.5,
  highlighterWidth: 16,
  eraserRadius: 18,
  storageFolder: "Ink Annotations",
  hasShownHint: false,
  enableLookup: true,
  toolbarCollapsed: false,
  toolbarPosition: "center",
  returnToPenAfterLookup: true
};

export class MobileInkSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: MobileInkPlugin
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "Mobile Ink Pencil" });

    new Setting(containerEl)
      .setName("启用查词 / 翻译")
      .setDesc("使用免费的 dictionaryapi.dev 与 MyMemory。查询时只发送你输入或选中的文字，不会上传笔记正文。")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableLookup).onChange(async (value) => {
          this.plugin.settings.enableLookup = value;
          await this.plugin.saveSettings();
          this.plugin.applySettingsToViews();
        })
      );

    new Setting(containerEl)
      .setName("关闭查词卡片后继续书写")
      .setDesc("关闭卡片或点回正文时自动回到原画笔。关闭此选项可连续点词查询。")
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.returnToPenAfterLookup)
        .onChange(async (value) => {
          this.plugin.settings.returnToPenAfterLookup = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("工具栏位置")
      .setDesc("选择顺手且不遮挡正文的位置，设置会自动记住。")
      .addDropdown((dropdown) => dropdown.addOptions({ left: "左下", center: "底部居中", right: "右下" })
        .setValue(this.plugin.settings.toolbarPosition).onChange(async (value) => {
          if (value !== "left" && value !== "center" && value !== "right") return;
          this.plugin.settings.toolbarPosition = value;
          await this.plugin.saveSettings();
          this.plugin.applySettingsToViews();
        }));

    new Setting(containerEl)
      .setName("手指书写")
      .setDesc("关闭时手指只用于滚动，Apple Pencil 才落墨。建议保持关闭。")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.allowFingerDrawing).onChange(async (value) => {
          this.plugin.settings.allowFingerDrawing = value;
          await this.plugin.saveSettings();
          this.plugin.applySettingsToViews();
        })
      );

    new Setting(containerEl)
      .setName("默认笔宽")
      .setDesc("1–24，单位 CSS 像素。")
      .addSlider((slider) =>
        slider
          .setLimits(1, 24, 0.5)
          .setValue(this.plugin.settings.defaultPenWidth)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.defaultPenWidth = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("荧光笔宽度")
      .setDesc("8–48，单位 CSS 像素。")
      .addSlider((slider) =>
        slider
          .setLimits(8, 48, 1)
          .setValue(this.plugin.settings.highlighterWidth)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.highlighterWidth = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("橡皮半径")
      .setDesc("整笔擦除的命中半径，单位 CSS 像素。")
      .addSlider((slider) =>
        slider
          .setLimits(8, 48, 1)
          .setValue(this.plugin.settings.eraserRadius)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.eraserRadius = value;
            await this.plugin.saveSettings();
            this.plugin.applySettingsToViews();
          })
      );

    new Setting(containerEl)
      .setName("标注存储目录")
      .setDesc("相对于库根目录。修改后新标注写入新目录，旧标注不会自动迁移。")
      .addText((text) =>
        text
          .setPlaceholder("Ink Annotations")
          .setValue(this.plugin.settings.storageFolder)
          .onChange(async (value) => {
            this.plugin.settings.storageFolder = value.trim() || "Ink Annotations";
            this.plugin.storage.folder = this.plugin.settings.storageFolder;
            await this.plugin.saveSettings();
          })
      );

    containerEl.createEl("p", {
      text: "标注是独立文件，不会写入笔记正文。同步库时请确保该目录包含在同步范围内。",
      cls: "setting-item-description"
    });
  }
}
