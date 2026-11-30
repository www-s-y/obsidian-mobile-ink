import { Notice } from "obsidian";
import {
  DictEntry,
  LookupError,
  detectDirection,
  isDictionaryCandidate,
  lookupDictionary,
  partOfSpeechZh,
  translateDefinitions,
  translateText
} from "./api";

export type LookupResult = {
  query: string;
  kind: "word" | "sentence";
  directionLabel: string;
  entry: DictEntry | null;
  translation: string | null;
  dictError: unknown;
  translationError: unknown;
};

/** Dictionary entry plus a Chinese gloss; never throws for partial failures. */
export async function lookupWordResult(
  text: string,
  onUpdate?: (result: LookupResult) => void
): Promise<LookupResult> {
  const query = text.trim();
  const [entry, translation] = await Promise.allSettled([
    lookupDictionary(query),
    translateText(query, "en", "zh-CN")
  ]);

  const result: LookupResult = {
    query,
    kind: "word",
    directionLabel: "英 → 中",
    entry: entry.status === "fulfilled" ? entry.value : null,
    translation: translation.status === "fulfilled" ? translation.value : null,
    dictError: entry.status === "rejected" ? entry.reason : null,
    translationError: translation.status === "rejected" ? translation.reason : null
  };

  if (result.entry && onUpdate) {
    onUpdate(result);
    await translateDefinitions(result.entry);
    onUpdate(result);
  } else if (result.entry) {
    await translateDefinitions(result.entry);
  }

  return result;
}

/**
 * Same as lookupWordResult but reports partial results, so the card can show the
 * dictionary entry without waiting for the usually slower machine translation.
 */
export function lookupWordStreaming(
  text: string,
  onUpdate: (result: LookupResult) => void
): Promise<LookupResult> {
  const query = text.trim();
  let entry: DictEntry | null = null;
  let translation: string | null = null;
  let dictError: unknown = null;
  let translationError: unknown = null;
  let pending = 2;

  const snapshot = (): LookupResult => ({
    query,
    kind: "word",
    directionLabel: "英 → 中",
    entry,
    translation,
    dictError,
    translationError
  });

  return new Promise((resolve) => {
    const finish = (): void => {
      pending -= 1;
      if (pending === 0) resolve(snapshot());
    };

    lookupDictionary(query)
      .then(async (value) => {
        entry = value;
        dictError = null;
        if (entry || translation) onUpdate(snapshot());
        if (entry) {
          await translateDefinitions(entry);
          onUpdate(snapshot());
        }
      })
      .catch((error) => {
        dictError = error;
      })
      .then(finish);

    translateText(query, "en", "zh-CN")
      .then((value) => {
        translation = value;
        translationError = null;
        if (entry || translation) onUpdate(snapshot());
      })
      .catch((error) => {
        translationError = error;
      })
      .then(finish);
  });
}

/** Sentence / phrase translation; errors are reported through the result. */
export async function translateResult(text: string): Promise<LookupResult> {
  const query = text.trim();
  const direction = detectDirection(query);
  try {
    const translation = await translateText(query, direction.from, direction.to);
    return {
      query,
      kind: "sentence",
      directionLabel: direction.label,
      entry: null,
      translation,
      dictError: null,
      translationError: null
    };
  } catch (error) {
    return {
      query,
      kind: "sentence",
      directionLabel: direction.label,
      entry: null,
      translation: null,
      dictError: null,
      translationError: error
    };
  }
}

export function lookupErrorMessage(error: unknown): string {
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

export function renderLookupResult(
  container: HTMLElement,
  result: LookupResult,
  compact = false
): void {
  container.empty();

  if (result.kind === "sentence") {
    if (result.translation) {
      renderTranslationCard(container, result.translation, result.directionLabel, result.query);
    } else {
      container.createDiv({
        cls: "mia-lookup-error",
        text: lookupErrorMessage(result.translationError)
      });
    }
    return;
  }

  const { entry, translation, dictError, translationError, query } = result;

  if (!entry && !translation) {
    const primary =
      [translationError, dictError].find(
        (error) => error instanceof LookupError && error.code !== "not-found"
      ) ??
      dictError ??
      translationError ??
      new Error("查询失败");
    container.createDiv({ cls: "mia-lookup-error", text: lookupErrorMessage(primary) });
    return;
  }

  const card = container.createDiv({ cls: "mia-word" });
  const head = card.createDiv({ cls: "mia-word-head" });
  head.createEl("span", { cls: "mia-word-title", text: entry?.word ?? query });

  if (entry?.phonetic) {
    head.createEl("span", { cls: "mia-word-phonetic", text: entry.phonetic });
  }
  if (entry?.audio) {
    const audioBtn = head.createEl("button", { cls: "mia-audio-btn", text: "发音" });
    audioBtn.addEventListener("click", () => playAudio(entry.audio as string));
  }

  if (translation) {
    const row = card.createDiv({ cls: "mia-word-translation" });
    row.createSpan({ text: translation });
    const copy = row.createEl("button", { cls: "mia-copy-btn", text: "复制" });
    copy.addEventListener("click", () => void copyText(translation, copy));
  }

  if (!entry) {
    const message =
      dictError instanceof LookupError && dictError.code === "not-found"
        ? "词典未收录这个词，下面是机器翻译。"
        : "词典暂时不可用，下面是机器翻译。";
    card.createDiv({ cls: "mia-word-missing", text: message });
    return;
  }

  const meanings = compact ? entry.meanings.slice(0, 3) : entry.meanings;
  for (const meaning of meanings) {
    if (meaning.definitions.length === 0) continue;
    const block = card.createDiv({ cls: "mia-meaning" });

    if (meaning.partOfSpeech) {
      const posRow = block.createDiv({ cls: "mia-pos" });
      posRow.createSpan({ cls: "mia-pos-en", text: meaning.partOfSpeech });
      const posZh = partOfSpeechZh(meaning.partOfSpeech);
      if (posZh) posRow.createSpan({ cls: "mia-pos-zh", text: posZh });
    }

    const definitions = compact ? meaning.definitions.slice(0, 3) : meaning.definitions;
    for (const definition of definitions) {
      const row = block.createDiv({ cls: "mia-def" });
      if (definition.zh) {
        row.createDiv({ cls: "mia-def-zh", text: definition.zh });
        row.createDiv({ cls: "mia-def-text is-secondary", text: definition.definition });
      } else {
        row.createDiv({ cls: "mia-def-text", text: definition.definition });
      }
      if (definition.example && !compact) {
        row.createDiv({ cls: "mia-def-example", text: definition.example });
      }
    }
  }

  if (translationError instanceof LookupError && translationError.code === "quota") {
    card.createDiv({ cls: "mia-lookup-note", text: "中文翻译额度已用完，仅显示英文释义。" });
  }
}

export function renderTranslationCard(
  container: HTMLElement,
  translated: string,
  label: string,
  source?: string
): void {
  container.empty();
  const card = container.createDiv({ cls: "mia-translation-card" });
  const head = card.createDiv({ cls: "mia-translation-head" });
  head.createSpan({ cls: "mia-translation-dir", text: label });
  const copy = head.createEl("button", { cls: "mia-copy-btn", text: "复制" });
  copy.addEventListener("click", () => void copyText(translated, copy));

  if (source && source.trim() && source.trim() !== translated.trim()) {
    card.createDiv({ cls: "mia-translation-source", text: source.trim() });
  }
  card.createDiv({ cls: "mia-translation", text: translated });
}

export async function copyText(text: string, button: HTMLButtonElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    new Notice("复制失败，请长按选择文本。");
    return;
  }
  button.setText("已复制");
  window.setTimeout(() => button.setText("复制"), 1500);
}

export function playAudio(url: string): void {
  try {
    const audio = new Audio(url);
    void audio.play().catch(() => new Notice("无法播放发音。"));
  } catch {
    new Notice("无法播放发音。");
  }
}

export function isWordQuery(text: string): boolean {
  return isDictionaryCandidate(text);
}
