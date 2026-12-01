import { Notice } from "obsidian";
import { isDictionaryCandidate } from "./api";
import { copyText, LookupResult, lookupWordStreaming, renderLookupResult, translateResult } from "./card";

export type PopupAnchor = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

type PopupOptions = {
  text: string;
  anchor: PopupAnchor;
  /** skip the dictionary and translate the whole selection */
  translateOnly?: boolean;
  onDetail: (text: string) => void;
  onClose?: () => void;
  onCollect?: (result: LookupResult) => Promise<void>;
};

const MARGIN = 10;
const MAX_WIDTH = 340;

let popupEl: HTMLElement | null = null;
let teardown: (() => void) | null = null;

export function closeLookupPopup(): void {
  const cleanup = teardown;
  teardown = null;
  const previous = popupEl;
  popupEl = null;
  previous?.remove();
  cleanup?.();
}

export function isLookupPopupOpen(): boolean {
  return popupEl !== null;
}

export function showLookupPopup(options: PopupOptions): void {
  closeLookupPopup();

  const el = document.body.createDiv({ cls: "mia-popup" });
  el.setAttribute("role", "dialog");
  popupEl = el;

  const head = el.createDiv({ cls: "mia-popup-head" });
  head.createSpan({ cls: "mia-popup-query", text: shorten(options.text) });
  const closeBtn = head.createEl("button", {
    cls: "mia-popup-close",
    attr: { type: "button", "aria-label": "关闭" },
    text: "×"
  });
  closeBtn.addEventListener("click", () => closeLookupPopup());

  const body = el.createDiv({ cls: "mia-popup-body" });
  body.createDiv({ cls: "mia-lookup-loading", text: "查询中…" });

  const foot = el.createDiv({ cls: "mia-popup-foot" });
  const retryBtn = foot.createEl("button", { text: "重试" });
  const detailBtn = foot.createEl("button", { text: "详细" });
  const copyBtn = foot.createEl("button", { text: "复制" });
  let latest: LookupResult | null = null;
  const collectBtn = options.onCollect ? foot.createEl("button", { text: "收藏" }) : null;
  if (collectBtn) {
    collectBtn.disabled = true;
    collectBtn.addEventListener("click", async () => {
      if (!latest || !options.onCollect) return;
      collectBtn.disabled = true;
      try {
        await options.onCollect(latest);
        collectBtn.setText("已收藏");
      } catch (error) {
        collectBtn.disabled = false;
        new Notice(`收藏失败：${String(error)}`);
      }
    });
  }
  detailBtn.addEventListener("click", () => {
    options.onDetail(options.text);
    closeLookupPopup();
  });
  copyBtn.addEventListener("click", () => {
    const value = body.querySelector(".mia-translation")?.textContent?.trim();
    const gloss = body.querySelector(".mia-word-translation span")?.textContent?.trim();
    void copyText(value || gloss || options.text, copyBtn);
  });

  const place = (): void => {
    if (!el.isConnected) return;
    el.style.width = `${Math.max(220, Math.min(MAX_WIDTH, window.innerWidth - MARGIN * 2))}px`;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = options.anchor.left;
    left = Math.max(MARGIN, Math.min(left, vw - rect.width - MARGIN));

    let top = options.anchor.bottom + 10;
    if (top + rect.height > vh - MARGIN) {
      const above = options.anchor.top - rect.height - 10;
      top = above > MARGIN ? above : Math.max(MARGIN, vh - rect.height - MARGIN);
    }

    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    el.addClass("is-placed");
  };

  place();
  window.requestAnimationFrame(place);
  window.setTimeout(() => {
    if (el.isConnected) el.addClass("is-interactive");
  }, 300);

  const onDocPointerDown = (event: PointerEvent): void => {
    const target = event.target as Node | null;
    if (target && el.contains(target)) return;
    closeLookupPopup();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") closeLookupPopup();
  };
  const onScroll = (event: Event): void => {
    const target = event.target as Node | null;
    if (target && el.contains(target)) return;
    closeLookupPopup();
  };
  const onResize = (): void => closeLookupPopup();
  let controller = new AbortController();

  document.addEventListener("pointerdown", onDocPointerDown, true);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", onResize);

  teardown = () => {
    controller.abort();
    document.removeEventListener("pointerdown", onDocPointerDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", onResize);
    options.onClose?.();
  };

  const query = options.text.trim();
  const paint = (result: Parameters<typeof renderLookupResult>[1]): void => {
    if (!el.isConnected) return;
    latest = result;
    if (collectBtn && collectBtn.textContent !== "已收藏") {
      collectBtn.disabled = !result.entry && !result.translation;
    }
    renderLookupResult(body, result, true);
    place();
  };

  const run = (): void => {
    controller.abort();
    controller = new AbortController();
    const signal = controller.signal;
    latest = null;
    retryBtn.disabled = true;
    if (collectBtn) collectBtn.disabled = true;
    body.empty();
    body.createDiv({ cls: "mia-lookup-loading", text: "查询中…" });
    const update = (result: LookupResult): void => { if (!signal.aborted) paint(result); };
    const request = !options.translateOnly && isDictionaryCandidate(query)
      ? lookupWordStreaming(query, update, signal)
      : translateResult(query, signal).then((result) => { update(result); return result; });
    void request.catch((error) => {
        if (signal.aborted || !el.isConnected) return;
        body.empty();
        body.createDiv({
          cls: "mia-lookup-error",
          text: error instanceof Error ? error.message : "查询失败"
        });
        place();
      }).finally(() => {
        if (!signal.aborted && el.isConnected) retryBtn.disabled = false;
      });
  };
  retryBtn.addEventListener("click", run);
  run();
}

function shorten(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 32 ? `${clean.slice(0, 32)}…` : clean;
}

export function noticeEmptySelection(): void {
  new Notice("没有取到文字：笔尖落在单词或句子上再试。", 4000);
}
