export type Tool = "pen" | "highlighter" | "eraser";

export type Point = {
  x: number;
  y: number;
  /** 0..1 */
  p: number;
  /** ms since stroke start */
  t: number;
};

export type MdAnchor = {
  /** block fingerprint */
  fp: string;
  /** element index path from the rendered container */
  path: number[];
  /** offset from the block's top-left corner, layout px */
  dx: number;
  dy: number;
  /** first characters of the block text, used when the fingerprint changes */
  quote?: string;
  /** block tag name, narrows the text fallback */
  tag?: string;
  text?: MdTextAnchor;
};

export type MdTextAnchor = {
  exact: string;
  prefix: string;
  suffix: string;
  offset: number;
  dx: number;
  dy: number;
};

export type Stroke = {
  id: string;
  tool: "pen" | "highlighter";
  color: string;
  width: number;
  /** 1-indexed PDF page, 0 for markdown */
  page: number;
  pts: Point[];
  anchor?: MdAnchor | null;
};

export type MdBlock = {
  el: HTMLElement;
  tag: string;
  fp: string;
  path: number[];
  left: number;
  top: number;
  width: number;
  height: number;
  /** normalized text, first 180 chars */
  text: string;
};

export type SerializedStroke = {
  i: string;
  t: "pen" | "highlighter";
  c: string;
  w: number;
  p: number;
  a?: [string, string, number, number, string?, string?];
  q?: MdTextAnchor;
  d: number[];
};

export type InkFile = {
  version: 1;
  kind: "markdown" | "pdf";
  source: string;
  pageWidth: number;
  pageHeight: number;
  pageTops?: number[];
  pageHeights?: number[];
  updatedAt: number;
  mdLayout?: { fontSize: string; lineHeight: string; paddingX: number; paddingTop: number };
  strokes: SerializedStroke[];
};

export type PageMetrics = {
  width: number;
  height: number;
  /** for PDF: per-page top offsets in layout px */
  pageTops?: number[];
  pageHeights?: number[];
};

export type ToolState = {
  tool: Tool;
  color: string;
  width: number;
  highlighterColor: string;
  highlighterWidth: number;
  eraserRadius: number;
  allowFinger: boolean;
};
