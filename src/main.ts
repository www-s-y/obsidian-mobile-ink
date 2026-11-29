import { Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { DEFAULT_SETTINGS, MobileInkSettingTab, MobileInkSettings } from "./settings";
import { InkStorage } from "./storage";
import { InkView, VIEW_TYPE_INK } from "./view";

export default class MobileInkPlugin extends Plugin {
  settings: MobileInkSettings = { ...DEFAULT_SETTINGS };
  storage!: InkStorage;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.storage = new InkStorage(this.app, this.settings.storageFolder);

    this.registerView(VIEW_TYPE_INK, (leaf: WorkspaceLeaf) => new InkView(leaf, this));

    this.addRibbonIcon("pencil", "用触控笔标注当前笔记", () => {
      void this.openInkForActiveFile();
    });

    this.addCommand({
      id: "open-ink-annotation",
      name: "用触控笔标注当前笔记 / PDF",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const ok = file instanceof TFile && (file.extension === "md" || file.extension === "pdf");
        if (checking) return ok;
        if (ok && file) void this.openInk(file);
        return true;
      }
    });

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (!(file instanceof TFile)) return;
        if (file.extension !== "md" && file.extension !== "pdf") return;
        menu.addItem((item) =>
          item
            .setTitle("用手写标注打开")
            .setIcon("pencil")
            .onClick(() => void this.openInk(file))
        );
      })
    );

    this.addSettingTab(new MobileInkSettingTab(this.app, this));
  }

  onunload(): void {
    this.app.workspace.detachLeavesOfType(VIEW_TYPE_INK);
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  applySettingsToViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_INK)) {
      const view = leaf.view;
      if (view instanceof InkView) view.applySettings();
    }
  }

  async openInkForActiveFile(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!(file instanceof TFile)) {
      new Notice("请先打开一个 Markdown 笔记或 PDF。");
      return;
    }
    if (file.extension !== "md" && file.extension !== "pdf") {
      new Notice("目前只支持 Markdown 与 PDF。");
      return;
    }
    await this.openInk(file);
  }

  async openInk(file: TFile): Promise<void> {
    const leaf = this.app.workspace.getLeaf(true);
    await leaf.setViewState({
      type: VIEW_TYPE_INK,
      active: true,
      state: { file: file.path }
    });
    this.app.workspace.revealLeaf(leaf);
  }
}
