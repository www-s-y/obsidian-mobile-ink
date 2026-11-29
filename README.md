# Mobile Ink Pencil

在 iPad 上用 Apple Pencil 直接在 Obsidian 的 **Markdown 笔记**和 **PDF** 上手写标注。源文件一个字节都不改，笔迹单独保存。

> 这是可测试的 v0.1，优先保证「笔能写、字能存、重开还在」。PDF 文本高亮、套索、导出等功能在路线图里。

## 功能

- Apple Pencil 压感书写，手指只负责滚动
- 画笔 / 荧光笔 / 整笔橡皮
- 7 种颜色、笔宽 1–48
- 撤销 / 重做 / 清空
- 0.5×–3× 缩放（工具栏按钮，暂不支持双指捏合）
- Markdown：按「块 + 相对偏移」锚定，正文改动后笔迹跟着段落走
- PDF：按页锚定，只渲染视口附近的页面，长文档不会一次性吃满内存
- 自动保存、后台切换强制落盘
- 标注存库内 `Ink Annotations/`，随 iCloud / Obsidian Sync 一起同步

## 安装（BRAT）

1. 在 Obsidian 里安装并启用 **BRAT**。
2. 命令面板运行 `BRAT: Add a beta plugin for testing`。
3. 输入仓库地址：`www-s-y/obsidian-mobile-ink`。
4. BRAT 会读取最新 Release 的 `manifest.json`、`main.js`、`styles.css`。
5. 在「第三方插件」里启用 **Mobile Ink Pencil**。

手动安装：把 `manifest.json`、`main.js`、`styles.css` 放进 `<库>/.obsidian/plugins/mobile-ink-pencil/`，重启 Obsidian。

## 使用

1. 打开一篇 Markdown 或 PDF。
2. 点左侧铅笔图标，或运行命令 `用触控笔标注当前笔记 / PDF`。
3. 用 Apple Pencil 写；手指上下滑动。
4. 底部工具栏切换画笔 / 荧光笔 / 橡皮、颜色、粗细。
5. 停笔约 0.7 秒自动保存；点底部工具栏最右侧的 `×` 退回原生视图。

## 数据存放在哪

```
<库>/Ink Annotations/<文件名>-<路径哈希>.ink.json
```

只包含笔迹点、颜色、粗细、页码与 Markdown 锚点，**不包含正文**。删除该文件等于清空这篇笔记的标注。

> 换库或重装插件时，这个目录会跟着库一起走；不要把它放进 `.obsidian/`。

## v0.1 已知限制

- Markdown 只做**块级**锚定：在一个段落内部大改文字，笔迹仍贴着这个段落，但不会逐行重排。
- 段落被删除或开头文字被改写时，笔迹会进入「未找到锚点」状态，停留在旧坐标，不会自动贴到别处。
- PDF 只有手写，还没有文本选择、高亮、下划线、批注。
- PDF 插入或删除页面后，按页码保存的笔迹会错位。
- 橡皮是**整笔擦除**，不是像素级局部擦除。
- PDF 中文缺字取决于 Obsidian 内置 pdf.js 的字体资源；遇到缺字请反馈具体文件。
- 不支持 Apple Pencil 双击 / squeeze：Obsidian 移动端 WebView 目前不向插件暴露该事件。
- 多设备同时修改同一篇标注可能产生同步冲突副本，目前没有自动合并。
- 重命名或移动笔记后，旧标注不会自动跟随（侧车文件名包含原路径哈希）。

## 开发

```bash
npm install
npm run dev      # watch
npm run build    # typecheck + production bundle
```

产物：`main.js`、`manifest.json`、`styles.css`。

发布：打 tag 后 GitHub Actions 会自动构建并上传这三个文件到 Release。

```bash
git tag 0.1.0
git push origin 0.1.0
```

## 许可

MIT
