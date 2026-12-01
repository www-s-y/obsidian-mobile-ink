import { App, normalizePath, TFile } from "obsidian";
import { hash32 } from "../util";
import { LookupResult } from "./card";
import { partOfSpeechZh } from "./api";

function plain(text: string): string {
  return text.replace(/\s+/g, " ").replace(/[\\`*_{}\[\]<>#|]/g, "\\$&").trim();
}

export class Vocabulary {
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly app: App) {}

  add(result: LookupResult, source: TFile, context: string): Promise<void> {
    const operation = this.writing.then(() => this.append(result, source, context));
    this.writing = operation.catch((error) => {
      console.error("[mobile-ink] vocabulary write failed", error);
    });
    return operation;
  }

  private async append(result: LookupResult, source: TFile, context: string): Promise<void> {
    const path = normalizePath("Ink Vocabulary.md");
    if (source.path === path) throw new Error("生词本自身的内容请收藏到其他笔记。");
    const marker = `<!-- mobile-ink:${hash32(`${source.path}|${result.query.toLowerCase()}|${context}`)} -->`;
    const link = this.app.fileManager.generateMarkdownLink(source, path);
    const lines = [`\n## ${plain(result.query)}`, marker];
    if (result.entry?.phonetic) lines.push(`\n${plain(result.entry.phonetic)}`);
    if (result.translation) lines.push(`\n${plain(result.translation)}`);
    for (const meaning of result.entry?.meanings ?? []) {
      const pos = partOfSpeechZh(meaning.partOfSpeech) || meaning.partOfSpeech;
      for (const definition of meaning.definitions) {
        lines.push(`- ${plain(pos)}：${plain(definition.zh || definition.definition)}`);
      }
    }
    if (context) lines.push(`\n> ${plain(context)}`);
    lines.push(`\n出处：${link}\n`);
    let file = this.app.vault.getAbstractFileByPath(path);
    if (!file) file = await this.app.vault.create(path, "# 生词与摘录\n");
    if (!(file instanceof TFile)) throw new Error("Ink Vocabulary.md 不是可写入的笔记文件。");
    await this.app.vault.process(file, (text) => text.includes(marker) ? text : text + lines.join("\n"));
  }
}
