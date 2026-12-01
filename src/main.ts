import { Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { DEFAULT_SETTINGS, MobileInkSettingTab, MobileInkSettings } from "./settings";
import { InkStorage } from "./storage";
import { InkView, VIEW_TYPE_INK } from "./view";
import { Vocabulary } from "./lookup/vocabulary";

export default class MobileInkPlugin extends Plugin {
  settings: MobileInkSettings = { ...DEFAULT_SETTINGS };
  storage!: InkStorage;
  vocabulary!: Vocabulary;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.storage = new InkStorage(this.app, this.settings.storageFolder);
    this.vocabulary = new Vocabulary(this.app);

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
    this.registerEvent(this.app.vault.on("rename", (entry, oldPath) => {
      const files = entry instanceof TFile ? [entry] : this.app.vault.getFiles()
        .filter((file) => file.path.startsWith(`${entry.path}/`));
      for (const file of files) {
        if (file.extension !== "md" && file.extension !== "pdf") continue;
        const previous = entry instanceof TFile ? oldPath : oldPath + file.path.slice(entry.path.length);
        void this.storage.rename(file, previous).catch((error) => {
          console.error("[mobile-ink] annotation move failed", error);
          new Notice(`标注迁移失败，旧数据已保留：${String(error)}`, 8000);
        });
      }
    }));
  }

  onunload(): void {
    this.app.workspace.detachLeavesOfType(VIEW_TYPE_INK);
    this.storage.dispose();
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
