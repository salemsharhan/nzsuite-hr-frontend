/**
 * ID card templates.
 *
 * Every template is a vector PDF split into two layers:
 *   - background: drawn first (pattern, base colour)
 *   - foreground: drawn over the photo (white panel, logo, accent bar)
 * The employee photo sits between the two layers, and the text is drawn last as
 * vector outlines, so the exported PDF keeps the template's original vector quality.
 *
 * All geometry is in PDF points (1/72 inch) with the origin at the TOP-LEFT of the card.
 */

export interface CmykColor {
  c: number;
  m: number;
  y: number;
  k: number;
}

export interface TemplateTextSlot {
  /** Right edge of the text (text is right-aligned, like the Arabic template). */
  rightX: number;
  /** Baseline position measured from the top of the card. */
  baselineY: number;
  /** Preferred font size in points. */
  size: number;
  /** Text shrinks down to this size before it is allowed to overflow. */
  minSize: number;
  /** Maximum width available for the text. */
  maxWidth: number;
  font: 'bold' | 'regular';
  /** Print colour (CMYK, matches the source template). */
  cmyk: CmykColor;
  /** Screen colour used for the on-screen preview. */
  rgb: string;
}

export interface IdCardTemplate {
  id: string;
  label: string;
  /** Card size in points. */
  width: number;
  height: number;
  backgroundPdf: string;
  foregroundPdf: string;
  fonts: { bold: string; regular: string };
  photo: {
    /** Distance from the top of the card to the top of the person's head. */
    headTop: number;
    /** Default width of the person cut-out. */
    personWidth: number;
    /** The cut-out must reach at least this far down so it disappears behind the panel. */
    minBottom: number;
  };
  name: TemplateTextSlot;
  subtitle: TemplateTextSlot;
}

const KDA_BASE = '/id-cards/kda';

export const KDA_TEMPLATE: IdCardTemplate = {
  id: 'kda',
  label: 'Kuwait Dyslexia Association (KDA)',
  // 153 x 242 pt = 54 x 85.4 mm (CR80 portrait)
  width: 153,
  height: 242,
  backgroundPdf: `${KDA_BASE}/kda-bg.pdf`,
  foregroundPdf: `${KDA_BASE}/kda-fg.pdf`,
  // Drop the official STC font files in the same folder and point these at them
  // to match the original artwork exactly; Tajawal (OFL) is the bundled default.
  fonts: {
    bold: `${KDA_BASE}/Tajawal-Bold.ttf`,
    regular: `${KDA_BASE}/Tajawal-Medium.ttf`,
  },
  photo: {
    headTop: 12,
    personWidth: 126,
    minBottom: 186,
  },
  name: {
    rightX: 127.5,
    baselineY: 208.05,
    size: 16.25,
    minSize: 9,
    maxWidth: 116,
    font: 'bold',
    cmyk: { c: 0.004, m: 0.504, y: 0.988, k: 0 },
    rgb: '#f69320',
  },
  subtitle: {
    rightX: 127.5,
    baselineY: 224.76,
    size: 10.96,
    minSize: 7,
    maxWidth: 116,
    font: 'regular',
    cmyk: { c: 0.594, m: 0.52, y: 0.465, k: 0.172 },
    rgb: '#69696e',
  },
};

export const ID_CARD_TEMPLATES: IdCardTemplate[] = [KDA_TEMPLATE];

export interface PhotoAdjust {
  /** Multiplier on the automatic size (1 = auto fit). */
  zoom: number;
  /** Horizontal offset in points. */
  dx: number;
  /** Vertical offset in points. */
  dy: number;
}

export const DEFAULT_ADJUST: PhotoAdjust = { zoom: 1, dx: 0, dy: 0 };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Where the (already cropped-to-person) photo goes on the card.
 * Auto-fit: the person is sized to `personWidth`, head at `headTop`, centred, and
 * stretched if needed so the bottom edge of the photo is hidden behind the panel.
 */
export function computePhotoRect(
  tpl: IdCardTemplate,
  photo: { width: number; height: number; touches?: { left: boolean; right: boolean; bottom: boolean } },
  adjust: PhotoAdjust,
): Rect {
  const { headTop, personWidth, minBottom } = tpl.photo;
  const { width: imgWidth, height: imgHeight, touches } = photo;
  // Where the person is cut off by the original photo's frame (shoulders/arms), that
  // straight edge must sit outside the card, otherwise it shows as a hard line.
  const bleed = 3;
  const cutLeft = !!touches?.left;
  const cutRight = !!touches?.right;

  let scale = personWidth / imgWidth;
  if (cutLeft && cutRight) scale = Math.max(scale, (tpl.width + 2 * bleed) / imgWidth);
  if (headTop + imgHeight * scale < minBottom) {
    scale = (minBottom - headTop) / imgHeight;
  }
  scale *= adjust.zoom;
  const w = imgWidth * scale;
  const h = imgHeight * scale;

  let x = (tpl.width - w) / 2;
  if (cutLeft && !cutRight) x = Math.min(x, -bleed);
  if (cutRight && !cutLeft) x = Math.max(x, tpl.width + bleed - w);
  return { x: x + adjust.dx, y: headTop + adjust.dy, w, h };
}
