import { abortLookup, checkSignal, LookupCache, LookupRequests } from "./cache";

export type DictDefinition = {
  definition: string;
  example?: string;
  /** Chinese translation of the definition, filled in lazily */
  zh?: string;
};

export type DictMeaning = {
  partOfSpeech: string;
  definitions: DictDefinition[];
};

export type DictEntry = {
  word: string;
  phonetic?: string;
  audio?: string;
  meanings: DictMeaning[];
};

export type LookupErrorCode = "network" | "not-found" | "quota" | "service" | "empty";

export class LookupError extends Error {
  constructor(
    public readonly code: LookupErrorCode,
    message: string
  ) {
    super(message);
    this.name = "LookupError";
  }
}

type Direction = {
  from: "en" | "zh-CN";
  to: "en" | "zh-CN";
  label: string;
};

const DICT_URL = "https://api.dictionaryapi.dev/api/v2/entries/en/";
const MM_URL = "https://api.mymemory.translated.net/get";
const MAX_CHUNK = 480;
const REQUEST_TIMEOUT = 12000;

const dictCache = new LookupCache<DictEntry | null>();
const translationCache = new LookupCache<string>();
const dictRequests = new LookupRequests<DictEntry>();
const translationRequests = new LookupRequests<string>();

export function isDictionaryCandidate(text: string): boolean {
  const value = text.trim();
  if (!value || value.length > 48) return false;
  if (/[\u4e00-\u9fff]/.test(value)) return false;
  return /^[A-Za-z][A-Za-z'’.-]*(?:\s+[A-Za-z][A-Za-z'’.-]*){0,2}$/.test(value);
}

export function detectDirection(text: string): Direction {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  return cjk > 0
    ? { from: "zh-CN", to: "en", label: "中 → 英" }
    : { from: "en", to: "zh-CN", label: "英 → 中" };
}

/** MyMemory limits decoded query text by UTF-8 bytes, not JavaScript characters. */
export function splitText(text: string, max = MAX_CHUNK): string[] {
  if (max < 4) throw new RangeError("The chunk budget must fit a UTF-8 code point.");
  const encoder = new TextEncoder();
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = start;
    let bytes = 0;
    let boundary = start;
    let boundaryBytes = 0;
    while (end < text.length) {
      const point = text.codePointAt(end)!;
      const char = String.fromCodePoint(point);
      const size = encoder.encode(char).length;
      if (bytes + size > max) break;
      bytes += size;
      end += char.length;
      if (/[。！？.!?\s]/.test(char)) {
        boundary = end;
        boundaryBytes = bytes;
      }
    }
    if (end < text.length && boundary > start && boundaryBytes >= max * 0.7) {
      end = boundary;
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

async function fetchJson(url: string, signal?: AbortSignal): Promise<{ response: Response; data: any }> {
  checkSignal(signal);
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, REQUEST_TIMEOUT);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" }
    });
    if (response.status === 429) throw new LookupError("quota", "查询过于频繁，请稍后再试。");
    if (response.status === 404) return { response, data: null };
    if (!response.ok) throw new LookupError("service", `服务返回 ${response.status}。`);
    let data: any;
    try {
      data = await response.json();
    } catch (error) {
      if (controller.signal.aborted) throw error;
      throw new LookupError("service", "服务返回的数据无法解析。");
    }
    checkSignal(signal);
    return { response, data };
  } catch (error) {
    if (signal?.aborted) throw abortLookup();
    if (error instanceof LookupError) throw error;
    if ((error as { name?: string } | null)?.name === "AbortError") {
      throw new LookupError("network", "请求超时，请检查网络。");
    }
    throw new LookupError("network", "网络不可用，请检查连接。");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ");
}

export async function lookupDictionary(word: string, signal?: AbortSignal): Promise<DictEntry> {
  checkSignal(signal);
  const key = word.trim().toLowerCase();
  const cached = dictCache.get(key);
  if (cached) {
    if (cached.value) return cached.value;
    throw new LookupError("not-found", "词典未收录这个词。");
  }
  return dictRequests.run(key, (sharedSignal) => requestDictionary(key, sharedSignal), signal);
}

async function requestDictionary(key: string, signal: AbortSignal): Promise<DictEntry> {
  const { response, data } = await fetchJson(`${DICT_URL}${encodeURIComponent(key)}`, signal);
  if (response.status === 404) {
    dictCache.set(key, null);
    throw new LookupError("not-found", "词典未收录这个词。");
  }
  if (!response.ok) {
    throw new LookupError("service", `词典服务返回 ${response.status}。`);
  }

  const entry = Array.isArray(data) ? data[0] : null;
  if (!entry) {
    dictCache.set(key, null);
    throw new LookupError("not-found", "词典未收录这个词。");
  }

  const phonetic =
    (typeof entry.phonetic === "string" && entry.phonetic) ||
    (Array.isArray(entry.phonetics)
      ? entry.phonetics.find((item: any) => typeof item?.text === "string" && item.text)?.text
      : "") ||
    "";

  let audio =
    (Array.isArray(entry.phonetics)
      ? entry.phonetics.find((item: any) => typeof item?.audio === "string" && item.audio)?.audio
      : "") || "";
  if (audio.startsWith("//")) audio = `https:${audio}`;
  else if (audio.startsWith("/")) audio = `https://api.dictionaryapi.dev${audio}`;

  const meanings: DictMeaning[] = Array.isArray(entry.meanings)
    ? entry.meanings.slice(0, 4).map((meaning: any) => ({
        partOfSpeech: typeof meaning?.partOfSpeech === "string" ? meaning.partOfSpeech : "",
        definitions: Array.isArray(meaning?.definitions)
          ? meaning.definitions.slice(0, 5).map((definition: any) => ({
              definition: typeof definition?.definition === "string" ? definition.definition : "",
              example: typeof definition?.example === "string" ? definition.example : undefined
            }))
          : []
      }))
    : [];

  const result: DictEntry = {
    word: typeof entry.word === "string" && entry.word ? entry.word : key,
    phonetic,
    audio,
    meanings
  };
  dictCache.set(key, result);
  return result;
}

/**
 * Fill `definition.zh` with Chinese translations.
 * All definitions of one word are numbered and sent in a single request (in
 * chunks of ~420 chars), so a word costs one extra request instead of ten.
 */
export async function translateDefinitions(entry: DictEntry, limit = 10, signal?: AbortSignal): Promise<void> {
  checkSignal(signal);
  const pending: DictDefinition[] = [];
  for (const meaning of entry.meanings) {
    for (const definition of meaning.definitions) {
      if (!definition.definition || definition.zh) continue;
      pending.push(definition);
      if (pending.length >= limit) break;
    }
    if (pending.length >= limit) break;
  }
  if (pending.length === 0) return;

  const chunks: DictDefinition[][] = [];
  let group: DictDefinition[] = [];
  let size = 0;
  for (const definition of pending) {
    const cost = definition.definition.length + 10;
    if (group.length > 0 && size + cost > 420) {
      chunks.push(group);
      group = [];
      size = 0;
    }
    group.push(definition);
    size += cost;
  }
  if (group.length > 0) chunks.push(group);

  for (const chunk of chunks) {
    const source = chunk.map((item, index) => `${index + 1}. ${item.definition}`).join("\n");
    let translated = "";
    try {
      translated = await translateText(source, "en", "zh-CN", signal);
    } catch (error) {
      checkSignal(signal);
      continue;
    }

    const byIndex = new Map<number, string>();
    for (const line of translated.split(/\n+/)) {
      const match = line.match(/^\s*(\d+)\s*[.、:：]\s*(.+)$/);
      if (match) byIndex.set(Number(match[1]), match[2].trim());
    }

    chunk.forEach((item, index) => {
      const zh = byIndex.get(index + 1);
      if (zh) item.zh = zh.replace(/[。.]$/, "");
    });
  }
}

const POS_ZH: Record<string, string> = {
  noun: "名词",
  verb: "动词",
  adjective: "形容词",
  adverb: "副词",
  pronoun: "代词",
  preposition: "介词",
  conjunction: "连词",
  interjection: "感叹词",
  exclamation: "感叹词",
  determiner: "限定词",
  article: "冠词",
  numeral: "数词",
  auxiliary: "助动词",
  "auxiliary verb": "助动词",
  "proper noun": "专有名词"
};

export function partOfSpeechZh(pos: string): string {
  return POS_ZH[pos.toLowerCase()] ?? "";
}

export async function translateText(text: string, from: string, to: string, signal?: AbortSignal): Promise<string> {
  checkSignal(signal);
  const source = text.trim();
  if (!source) throw new LookupError("empty", "没有可翻译的内容。");

  const cacheKey = `${from}|${to}|${source}`;
  const cached = translationCache.get(cacheKey);
  if (cached) return cached.value;

  return translationRequests.run(cacheKey, async (sharedSignal) => {
    const result = await requestTranslation(source, from, to, sharedSignal);
    translationCache.set(cacheKey, result);
    return result;
  }, signal);
}

async function requestTranslation(source: string, from: string, to: string, signal: AbortSignal): Promise<string> {
  const chunks = splitText(source, MAX_CHUNK);
  const parts: string[] = [];

  for (const chunk of chunks) {
    const url = `${MM_URL}?q=${encodeURIComponent(chunk)}&langpair=${encodeURIComponent(`${from}|${to}`)}`;
    const { data } = await fetchJson(url, signal);

    const status = Number(data?.responseStatus ?? 0);
    const details = String(data?.responseDetails ?? "");
    const translated = String(data?.responseData?.translatedText ?? "");

    if (data?.quotaFinished) {
      throw new LookupError("quota", "今日免费翻译额度已用完。");
    }
    if (status !== 200) {
      if (/QUERY LENGTH LIMIT/i.test(details)) {
        throw new LookupError("service", "文本超过单次翻译长度限制。");
      }
      if (/MYMEMORY WARNING|QUOTA/i.test(details) || status === 429) {
        throw new LookupError("quota", "今日免费翻译额度可能已用完。");
      }
      throw new LookupError("service", details || `翻译服务返回 ${status}。`);
    }
    if (!translated) {
      throw new LookupError("service", "翻译服务没有返回内容。");
    }
    if (/MYMEMORY WARNING|QUERY LENGTH LIMIT|PLEASE SELECT TWO DISTINCT/i.test(translated)) {
      throw new LookupError("quota", translated);
    }

    parts.push(decodeEntities(translated));
  }

  const result = parts.join(from === "en" ? " " : "");
  return result;
}

export function clearLookupCache(): void {
  dictCache.clear();
  translationCache.clear();
}
