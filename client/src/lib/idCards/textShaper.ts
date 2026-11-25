/**
 * Turns a line of text into vector glyph outlines using HarfBuzz, so Arabic is
 * joined and ordered correctly and the PDF output stays fully vector.
 */
import type { TemplateTextSlot } from './templates';

type HarfBuzz = typeof import('harfbuzzjs');
type HbFont = InstanceType<HarfBuzz['Font']>;

interface PathCommand {
  type: string;
  values: number[];
}

/** Shaped text in points. Origin = left end of the baseline, y axis pointing UP. */
export interface ShapedText {
  width: number;
  size: number;
  commands: PathCommand[];
}

/** Text placed on the card: `x` is the left edge, `baselineY` is from the card top. */
export interface PlacedText extends ShapedText {
  x: number;
  baselineY: number;
}

let hbPromise: Promise<HarfBuzz> | null = null;
const loadHarfBuzz = () => {
  if (!hbPromise) hbPromise = import('harfbuzzjs');
  return hbPromise;
};

const fontCache = new Map<string, Promise<{ font: HbFont; upem: number }>>();

function loadFont(url: string) {
  let entry = fontCache.get(url);
  if (!entry) {
    entry = (async () => {
      const hb = await loadHarfBuzz();
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Could not load font ${url}`);
      const data = new Uint8Array(await res.arrayBuffer());
      const face = new hb.Face(new hb.Blob(data), 0);
      return { font: new hb.Font(face), upem: face.upem };
    })();
    entry.catch(() => fontCache.delete(url));
    fontCache.set(url, entry);
  }
  return entry;
}

/** Shape `text` at `size` points. */
export async function shapeText(fontUrl: string, text: string, size: number): Promise<ShapedText> {
  const hb = await loadHarfBuzz();
  const { font, upem } = await loadFont(fontUrl);
  const s = size / upem;

  const buffer = new hb.Buffer();
  buffer.addText(text);
  buffer.guessSegmentProperties();
  hb.shape(font, buffer);
  const infos = buffer.getGlyphInfos();
  const positions = buffer.getGlyphPositions();

  const commands: PathCommand[] = [];
  let pen = 0;
  // HarfBuzz returns glyphs in visual (left-to-right) order, also for RTL text.
  infos.forEach((info, i) => {
    const pos = positions[i];
    const ox = (pen + pos.xOffset) * s;
    const oy = pos.yOffset * s;
    for (const cmd of font.glyphToJson(info.codepoint)) {
      const values = cmd.values.map((v, idx) => (idx % 2 === 0 ? ox + v * s : oy + v * s));
      commands.push({ type: cmd.type, values });
    }
    pen += pos.xAdvance;
  });

  return { width: pen * s, size, commands };
}

/** Shape text for a template slot: right-aligned, shrunk to fit the available width. */
export async function layoutSlotText(
  slot: TemplateTextSlot,
  fontUrl: string,
  text: string,
): Promise<PlacedText | null> {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (!clean) return null;
  let shaped = await shapeText(fontUrl, clean, slot.size);
  if (shaped.width > slot.maxWidth) {
    const size = Math.max(slot.minSize, (slot.size * slot.maxWidth) / shaped.width);
    shaped = await shapeText(fontUrl, clean, size);
  }
  if (shaped.width > slot.maxWidth) {
    // Still too long at the minimum size: condense horizontally so it never leaves the card.
    const k = slot.maxWidth / shaped.width;
    shaped = {
      ...shaped,
      width: slot.maxWidth,
      commands: shaped.commands.map((c) => ({
        type: c.type,
        values: c.values.map((v, i) => (i % 2 === 0 ? v * k : v)),
      })),
    };
  }
  return { ...shaped, x: slot.rightX - shaped.width, baselineY: slot.baselineY };
}

const fmt = (n: number) => Number(n.toFixed(3)).toString();

/**
 * SVG path for pdf-lib's `drawSvgPath`, which flips the y axis itself:
 * we emit y-down coordinates relative to the text origin.
 */
export function toSvgPath(text: ShapedText): string {
  return text.commands
    .map((c) => {
      if (c.type === 'Z') return 'Z';
      const v = c.values.map((n, i) => fmt(i % 2 === 0 ? n : -n));
      return `${c.type}${v.join(' ')}`;
    })
    .join('');
}

/** Draw placed text onto a canvas whose units are already scaled to points. */
export function fillTextOnCanvas(ctx: CanvasRenderingContext2D, text: PlacedText, color: string) {
  const p = new Path2D();
  const X = (n: number) => text.x + n;
  const Y = (n: number) => text.baselineY - n;
  for (const c of text.commands) {
    const v = c.values;
    switch (c.type) {
      case 'M':
        p.moveTo(X(v[0]), Y(v[1]));
        break;
      case 'L':
        p.lineTo(X(v[0]), Y(v[1]));
        break;
      case 'Q':
        p.quadraticCurveTo(X(v[0]), Y(v[1]), X(v[2]), Y(v[3]));
        break;
      case 'C':
        p.bezierCurveTo(X(v[0]), Y(v[1]), X(v[2]), Y(v[3]), X(v[4]), Y(v[5]));
        break;
      case 'Z':
        p.closePath();
        break;
    }
  }
  ctx.fillStyle = color;
  ctx.fill(p, 'nonzero');
}
