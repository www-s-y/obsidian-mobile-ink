# Mobile Ink Pencil

在 iPad 上用 Apple Pencil 直接在 Obsidian 的 **Markdown 笔记**和 **PDF** 上手写标注。源文件一个字节都不改，笔迹单独保存。

> 这是可测试的 v0.2，优先保证「笔能写、字能存、重开还在」，并加了免费查词与整句翻译。PDF 文本高亮、套索、导出等功能在路线图里。

## 功能

- Apple Pencil 压感书写，手指只负责滚动
- 画笔 / 荧光笔 / 整笔橡皮
- 8 种颜色（含白色）、笔宽 1–48
- 撤销 / 重做 / 清空
- 0.5×–3× 缩放（工具栏按钮，暂不支持双指捏合）
- 免费查词：英文音标、发音、释义 + 中文机翻
- 免费整句翻译：中英自动判断方向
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
5. 停笔约 0.7 秒自动保存；点底部工具栏最右侧的「退出」退回原生视图。

## 查词 / 翻译

- **用笔点词（Markdown 和 PDF 都支持）**：点工具栏「选词」，用 Apple Pencil 点单词，松手立即在词旁弹出释义和中文翻译。
- **圈选整段**：在选词模式下用笔圈住一片文字，画圈轨迹会实时显示，松手后按圈内文字自动拼成一段并翻译。圈内文字从左上到右下按阅读顺序拼接，英文自动补空格。
- **划整句**：笔尖横向划过一个句子（细长笔画）仍按起点到终点取整句。
- 点「完成」回到书写。
- **PDF**：走 pdf.js 文本层，点哪查哪；扫描版没有文本层，改用「查词」粘贴。
- **手动输入**：点「查词」，输入或粘贴文本，可查词、翻译、从剪贴板读取。
- **英文单词 / 短语**：显示音标、发音、英文释义，并附中文机翻。
- **整句**：自动判断中英方向，整句翻译。
- 服务：`dictionaryapi.dev`（词典）+ `MyMemory`（翻译），都免费、无需 API Key。
- 限制：MyMemory 匿名额度约 5000 字符/天、单次 500 字符；长文本会自动分段，额度用完会提示。
- 隐私：只发送你主动查询的文字，不上传笔记正文。可在设置里关闭「查词 / 翻译」。

## 数据存放在哪

```
<库>/Ink Annotations/<文件名>-<路径哈希>.ink.json
```

只包含笔迹点、颜色、粗细、页码与 Markdown 锚点，**不包含正文**。删除该文件等于清空这篇笔记的标注。

> 换库或重装插件时，这个目录会跟着库一起走；不要把它放进 `.obsidian/`。

## 已知限制

- Markdown 只做**块级**锚定：在一个段落内部大改文字，笔迹仍贴着这个段落，但不会逐行重排。
- 段落被删除或开头文字被改写时，笔迹会进入「未找到锚点」状态，停留在旧坐标，不会自动贴到别处。
- PDF 只有手写，还没有文本高亮、下划线、批注。
- 扫描版 PDF（无文本层）不能点词，只能用「查词」粘贴。
- 查词 / 翻译依赖第三方免费服务，网络不可达或限流时会失败；机器翻译质量有限。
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

发布：本地 `npm run build` 后，把 `main.js`、`manifest.json`、`styles.css` 上传到对应 tag 的 Release。

```bash
git tag 0.2.0
git push origin 0.2.0
```

## 许可

MIT
