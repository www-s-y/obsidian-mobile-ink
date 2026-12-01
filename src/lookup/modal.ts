import { App, Modal, Notice } from "obsidian";
import { detectDirection, isDictionaryCandidate } from "./api";
import { lookupErrorMessage, lookupWordResult, renderLookupResult, translateResult } from "./card";

export class LookupModal extends Modal {
  private inputEl!: HTMLTextAreaElement;
  private resultEl!: HTMLElement;
  private wordBtn!: HTMLButtonElement;
  private translateBtn!: HTMLButtonElement;
  private busy = false;
  private initialText: string;
  private hint: string;
  private controller: AbortController | null = null;
  private closed = false;

  constructor(app: App, initialText = "", hint = "") {
    super(app);
    this.initialText = initialText;
    this.hint = hint;
  }

  onOpen(): void {
    this.closed = false;
    this.modalEl.addClass("mia-lookup-modal");
    this.titleEl.setText("查词 / 翻译");

    const wrap = this.contentEl.createDiv({ cls: "mia-lookup" });

    this.inputEl = wrap.createEl("textarea", {
      cls: "mia-lookup-input",
      attr: {
        rows: "3",
        placeholder: "输入或粘贴英文单词、中文词或整句…",
        spellcheck: "false",
        maxlength: "2000"
      }
    });
    this.inputEl.value = this.initialText;

    if (this.hint) {
      wrap.createDiv({ cls: "mia-lookup-hint", text: this.hint });
    }

    const actions = wrap.createDiv({ cls: "mia-lookup-actions" });
    this.wordBtn = actions.createEl("button", { cls: "mod-cta", text: "查词" });
    this.translateBtn = actions.createEl("button", { text: "翻译" });
    const pasteBtn = actions.createEl("button", { text: "粘贴" });

    this.resultEl = wrap.createDiv({ cls: "mia-lookup-result" });

    wrap.createDiv({
      cls: "mia-lookup-footer",
      text: "词典：dictionaryapi.dev · 翻译：MyMemory（免费，约 5000 字符/天）。查询文本会发送到这两个服务。"
    });

    this.inputEl.addEventListener("input", () => this.updateButtons());
    this.inputEl.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        void this.runAuto();
      }
    });

    this.wordBtn.addEventListener("click", () => void this.runWord());
    this.translateBtn.addEventListener("click", () => void this.runTranslation());
    pasteBtn.addEventListener("click", () => void this.pasteFromClipboard());

    this.updateButtons();

    if (this.initialText.trim()) {
      void this.runAuto();
    }
  }

  onClose(): void {
    this.closed = true;
    this.controller?.abort();
    this.contentEl.empty();
  }

  private updateButtons(): void {
    const value = this.inputEl.value.trim();
    const candidate = isDictionaryCandidate(value);
    this.wordBtn.disabled = this.busy || !candidate;
    this.translateBtn.disabled = this.busy || !value;
    this.wordBtn.toggleClass("mod-cta", candidate);
    this.translateBtn.toggleClass("mod-cta", !candidate && Boolean(value));
  }

  private async pasteFromClipboard(): Promise<void> {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        new Notice("剪贴板是空的。");
        return;
      }
      this.inputEl.value = text;
      this.updateButtons();
      void this.runAuto();
    } catch {
      new Notice("无法读取剪贴板，请手动粘贴。");
    }
  }

  private async runAuto(): Promise<void> {
    if (isDictionaryCandidate(this.inputEl.value)) {
      await this.runWord();
    } else {
      await this.runTranslation();
    }
  }

  private setBusy(value: boolean): void {
    this.busy = value;
    this.updateButtons();
  }

  private loading(text: string): void {
    this.resultEl.empty();
    this.resultEl.createDiv({ cls: "mia-lookup-loading", text });
  }

  private async runWord(): Promise<void> {
    if (this.busy) return;
    const text = this.inputEl.value.trim();
    if (!text) {
      new Notice("先输入一个英文单词或短语。");
      return;
    }
    if (!isDictionaryCandidate(text)) {
      new Notice("查词只支持英文单词或短语；整句请点「翻译」。");
      return;
    }

    this.setBusy(true);
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.loading("查询中…");

    try {
      const result = await lookupWordResult(text, (partial) => this.render(partial), controller.signal);
      this.render(result);
    } catch (error) {
      if (!controller.signal.aborted) this.renderError(error);
    } finally {
      if (!this.closed) this.setBusy(false);
    }
  }

  private async runTranslation(): Promise<void> {
    if (this.busy) return;
    const text = this.inputEl.value.trim();
    if (!text) {
      new Notice("先输入或粘贴要翻译的内容。");
      return;
    }
    if (text.length > 2000) {
      new Notice("文本过长，请分段翻译（单次最多 2000 字符）。");
      return;
    }

    const direction = detectDirection(text);
    this.setBusy(true);
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.loading("翻译中…");

    try {
      const result = await translateResult(text, controller.signal);
      this.render({ ...result, directionLabel: direction.label });
    } catch (error) {
      if (!controller.signal.aborted) this.renderError(error);
    } finally {
      if (!this.closed) this.setBusy(false);
    }
  }

  private render(result: Parameters<typeof renderLookupResult>[1]): void {
    if (this.closed) return;
    renderLookupResult(this.resultEl, result);
  }

  private renderError(error: unknown): void {
    this.resultEl.empty();
    this.resultEl.createDiv({ cls: "mia-lookup-error", text: lookupErrorMessage(error) });
  }
}
