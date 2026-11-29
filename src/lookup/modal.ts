import { App, Modal, Notice } from "obsidian";
import {
  DictEntry,
  LookupError,
  detectDirection,
  isDictionaryCandidate,
  lookupDictionary,
  translateText
} from "./api";

export class LookupModal extends Modal {
  private inputEl!: HTMLTextAreaElement;
  private resultEl!: HTMLElement;
  private wordBtn!: HTMLButtonElement;
  private translateBtn!: HTMLButtonElement;
  private busy = false;
  private initialText: string;
  private hint: string;

  constructor(app: App, initialText = "", hint = "") {
    super(app);
    this.initialText = initialText;
    this.hint = hint;
  }

  onOpen(): void {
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
    this.loading("查询中…");

    try {
      const [dict, translation] = await Promise.allSettled([
        lookupDictionary(text),
        translateText(text, "en", "zh-CN")
      ]);

      this.renderWord(
        dict.status === "fulfilled" ? dict.value : null,
        translation.status === "fulfilled" ? translation.value : null,
        dict.status === "rejected" ? dict.reason : null,
        translation.status === "rejected" ? translation.reason : null,
        text
      );
    } finally {
      this.setBusy(false);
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
    this.loading("翻译中…");

    try {
      const translated = await translateText(text, direction.from, direction.to);
      this.renderTranslation(translated, direction.label);
    } catch (error) {
      this.renderError(error);
    } finally {
      this.setBusy(false);
    }
  }

  private renderWord(
    entry: DictEntry | null,
    translation: string | null,
    dictError: unknown,
    translationError: unknown,
    query: string
  ): void {
    this.resultEl.empty();

    if (!entry && !translation) {
      const primary =
        [translationError, dictError].find(
          (error) => error instanceof LookupError && error.code !== "not-found"
        ) ??
        dictError ??
        translationError ??
        new Error("查询失败");
      this.renderError(primary);
      return;
    }

    const card = this.resultEl.createDiv({ cls: "mia-word" });
    const head = card.createDiv({ cls: "mia-word-head" });
    head.createEl("span", { cls: "mia-word-title", text: entry?.word ?? query });

    if (entry?.phonetic) {
      head.createEl("span", { cls: "mia-word-phonetic", text: entry.phonetic });
    }
    if (entry?.audio) {
      const audioBtn = head.createEl("button", { cls: "mia-audio-btn", text: "发音" });
      audioBtn.addEventListener("click", () => this.playAudio(entry.audio as string));
    }

    if (translation) {
      const row = card.createDiv({ cls: "mia-word-translation" });
      row.createSpan({ text: translation });
      const copy = row.createEl("button", { cls: "mia-copy-btn", text: "复制" });
      copy.addEventListener("click", () => void this.copy(translation, copy));
    }

    if (!entry) {
      const message =
        dictError instanceof LookupError && dictError.code === "not-found"
          ? "词典未收录这个词，下面是机器翻译。"
          : "词典暂时不可用，下面是机器翻译。";
      card.createDiv({ cls: "mia-word-missing", text: message });
      return;
    }

    for (const meaning of entry.meanings) {
      if (meaning.definitions.length === 0) continue;
      const block = card.createDiv({ cls: "mia-meaning" });
      if (meaning.partOfSpeech) {
        block.createDiv({ cls: "mia-pos", text: meaning.partOfSpeech });
      }
      for (const definition of meaning.definitions) {
        const row = block.createDiv({ cls: "mia-def" });
        row.createDiv({ cls: "mia-def-text", text: definition.definition });
        if (definition.example) {
          row.createDiv({ cls: "mia-def-example", text: definition.example });
        }
      }
    }

    if (translationError instanceof LookupError && translationError.code === "quota") {
      card.createDiv({ cls: "mia-lookup-note", text: "中文翻译额度已用完，仅显示英文释义。" });
    }
  }

  private renderTranslation(translated: string, label: string): void {
    this.resultEl.empty();
    const card = this.resultEl.createDiv({ cls: "mia-translation-card" });
    const head = card.createDiv({ cls: "mia-translation-head" });
    head.createSpan({ cls: "mia-translation-dir", text: label });
    const copy = head.createEl("button", { cls: "mia-copy-btn", text: "复制" });
    copy.addEventListener("click", () => void this.copy(translated, copy));
    card.createDiv({ cls: "mia-translation", text: translated });
  }

  private renderError(error: unknown): void {
    this.resultEl.empty();
    this.resultEl.createDiv({ cls: "mia-lookup-error", text: this.errorMessage(error) });
  }

  private errorMessage(error: unknown): string {
    if (error instanceof LookupError) {
      switch (error.code) {
        case "not-found":
          return "没有找到这个词。";
        case "quota":
          return "今日免费翻译额度可能已用完（MyMemory 约 5000 字符/天）。明天再试，或缩短文本。";
        case "network":
          return "网络不可用或请求超时，请检查连接。";
        case "empty":
          return "没有可查询的内容。";
        default:
          return error.message || "服务暂时不可用。";
      }
    }
    return "查询失败，请稍后再试。";
  }

  private async copy(text: string, button: HTMLButtonElement): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      new Notice("复制失败，请长按选择文本。");
      return;
    }
    button.setText("已复制");
    window.setTimeout(() => button.setText("复制"), 1500);
  }

  private playAudio(url: string): void {
    try {
      const audio = new Audio(url);
      void audio.play().catch(() => new Notice("无法播放发音。"));
    } catch {
      new Notice("无法播放发音。");
    }
  }
}
