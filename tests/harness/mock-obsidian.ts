export const fixture = {
  markdown: "# Markdown 阅读与标注\n\nRead carefully and keep your annotations close to the original words. The **important** idea is to understand the context before translating a sentence.\n\n这是一篇用于验证的笔记。Apple Pencil 负责书写，手指负责移动页面；切换分屏后，文字与笔迹应保持相同的相对位置。\n\n" +
    Array.from({ length: 30 }, (_, index) => `Paragraph ${index + 1}: Learning a language takes practice. Keep reading, highlight useful expressions, and collect vocabulary with its context.`).join("\n\n"),
  files: new Map<string, string>(),
  failWrites: false,
  offline: false,
  notices: [] as string[]
};

const proto = HTMLElement.prototype as any;
proto.createEl = function(tag: string, options: any = {}) {
  const el = document.createElement(tag);
  if (options.cls) el.className = options.cls;
  if (options.text) el.textContent = options.text;
  for (const [name, value] of Object.entries(options.attr ?? {})) el.setAttribute(name, String(value));
  this.appendChild(el);
  return el;
};
proto.createDiv = function(options: any) { return this.createEl("div", options); };
proto.createSpan = function(options: any) { return this.createEl("span", options); };
proto.empty = function() { this.replaceChildren(); };
proto.setText = function(text: string) { this.textContent = text; };
proto.addClass = function(...names: string[]) { this.classList.add(...names); };
proto.removeClass = function(...names: string[]) { this.classList.remove(...names); };
proto.toggleClass = function(name: string, value: boolean) { this.classList.toggle(name, value); };

export class TFile {
  path: string;
  basename: string;
  extension: string;
  constructor(path: string) {
    this.path = path;
    this.basename = path.split("/").pop()!.replace(/\.[^.]+$/, "");
    this.extension = path.split(".").pop()!;
  }
}

export class FileView {
  app: any; contentEl: HTMLElement; file: TFile | null = null;
  private cleanups: Array<() => void> = [];
  constructor(public leaf: any) { this.app = leaf.app; this.contentEl = leaf.containerEl; }
  async onLoadFile(file: TFile) { this.file = file; }
  async onUnloadFile(_file: TFile) { this.file = null; }
  register(cleanup: () => void) { this.cleanups.push(cleanup); }
  registerDomEvent(el: EventTarget, name: string, callback: EventListener) {
    el.addEventListener(name, callback);
    this.register(() => el.removeEventListener(name, callback));
  }
}

export class Notice {
  constructor(message: string) {
    fixture.notices.push(message);
    const el = document.querySelector("#notices")!;
    el.textContent = message;
  }
}

export class Modal {
  modalEl = document.createElement("div");
  titleEl = document.createElement("h2");
  contentEl = document.createElement("div");
  constructor(public app: any) { this.modalEl.append(this.titleEl, this.contentEl); }
  open() { this.modalEl.className = "test-modal"; document.body.append(this.modalEl); (this as any).onOpen?.(); }
}

export class Menu {
  items: Array<{ title: string; action: () => void }> = [];
  addItem(build: (item: any) => void) {
    const entry = { title: "", action: () => {} };
    const item = {
      setTitle: (title: string) => { entry.title = title; return item; },
      setIcon: () => item,
      onClick: (action: () => void) => { entry.action = action; return item; }
    };
    build(item); this.items.push(entry);
  }
  addSeparator() {}
  showAtPosition() {
    document.querySelector(".test-menu")?.remove();
    const menu = document.createElement("div"); menu.className = "test-menu";
    for (const entry of this.items) {
      const button = document.createElement("button"); button.textContent = entry.title;
      button.onclick = () => { menu.remove(); entry.action(); };
      menu.append(button);
    }
    document.body.append(menu);
  }
}

export class PluginSettingTab {}
export class Setting {}
export const normalizePath = (path: string) => path.replace(/\\/g, "/").replace(/\/+/g, "/");
export const setIcon = (el: HTMLElement, icon: string) => {
  el.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M5 18L18 5M5 18l1-5 5 5-6 0Z"/></svg>';
  el.dataset.icon = icon;
};
export const loadPdfJs = async () => { throw Error("The fixture tests Markdown only."); };

export const MarkdownRenderer = {
  async render(_app: unknown, markdown: string, root: HTMLElement) {
    root.replaceChildren();
    for (const paragraph of markdown.split(/\n\n+/)) {
      const heading = paragraph.startsWith("# ");
      const el = document.createElement(heading ? "h1" : "p");
      const text = heading ? paragraph.slice(2) : paragraph;
      const parts = text.split(/(\*\*.*?\*\*)/g);
      for (const part of parts) {
        if (part.startsWith("**")) {
          const strong = document.createElement("strong"); strong.textContent = part.slice(2, -2); el.append(strong);
        } else el.append(document.createTextNode(part));
      }
      root.append(el);
    }
  }
};
