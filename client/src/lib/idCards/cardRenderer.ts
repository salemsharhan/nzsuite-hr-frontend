/**
 * Renders ID cards two ways from the same layout:
 *   - to a canvas, for the on-screen preview
 *   - to a vector PDF (pdf-lib), for print
 */
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocument as PDFDocumentType } from 'pdf-lib';
import {
  computePhotoRect,
  type IdCardTemplate,
  type PhotoAdjust,
  type TemplateTextSlot,
} from './templates';
import { fillTextOnCanvas, layoutSlotText, toSvgPath, type PlacedText } from './textShaper';

export interface CardPhoto {
  blob: Blob;
  bitmap: ImageBitmap;
  width: number;
  height: number;
  touches?: { left: boolean; right: boolean; bottom: boolean };
}

export interface CardContent {
  name: string;
  subtitle: string;
  photo?: CardPhoto | null;
  adjust: PhotoAdjust;
}

export type PdfLayout = 'card' | 'a4';

// ---------------------------------------------------------------------------
// Template assets
// ---------------------------------------------------------------------------

const bytesCache = new Map<string, Promise<ArrayBuffer>>();
function fetchBytes(url: string) {
  let p = bytesCache.get(url);
  if (!p) {
    p = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`Could not load ${url}`);
      return r.arrayBuffer();
    });
    p.catch(() => bytesCache.delete(url));
    bytesCache.set(url, p);
  }
  return p;
}

let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | null = null;
const loadPdfjs = () => {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist').then((mod) => {
      mod.GlobalWorkerOptions.workerSrc = pdfjsWorker;
      return mod;
    });
  }
  return pdfjsPromise;
};

/** Pixels per point used for the preview layer bitmaps. */
const PREVIEW_LAYER_SCALE = 5;

interface PreviewLayers {
  background: ImageBitmap;
  foreground: ImageBitmap;
}
const layerCache = new Map<string, Promise<PreviewLayers>>();

async function rasterizePdfLayer(url: string, transparent: boolean): Promise<ImageBitmap> {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array((await fetchBytes(url)).slice(0));
  const task = pdfjs.getDocument({ data });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: PREVIEW_LAYER_SCALE });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is not available');
    await page.render({
      canvas,
      canvasContext: ctx,
      viewport,
      background: transparent ? 'rgba(0,0,0,0)' : 'white',
    }).promise;
    return await createImageBitmap(canvas);
  } finally {
    await task.destroy();
  }
}

export function loadPreviewLayers(tpl: IdCardTemplate): Promise<PreviewLayers> {
  let p = layerCache.get(tpl.id);
  if (!p) {
    p = (async () => {
      const [background, foreground] = await Promise.all([
        rasterizePdfLayer(tpl.backgroundPdf, false),
        rasterizePdfLayer(tpl.foregroundPdf, true),
      ]);
      return { background, foreground };
    })();
    p.catch(() => layerCache.delete(tpl.id));
    layerCache.set(tpl.id, p);
  }
  return p;
}

function slotFont(tpl: IdCardTemplate, slot: TemplateTextSlot) {
  return slot.font === 'bold' ? tpl.fonts.bold : tpl.fonts.regular;
}

async function layoutTexts(tpl: IdCardTemplate, card: CardContent) {
  const [name, subtitle] = await Promise.all([
    layoutSlotText(tpl.name, slotFont(tpl, tpl.name), card.name),
    layoutSlotText(tpl.subtitle, slotFont(tpl, tpl.subtitle), card.subtitle),
  ]);
  return { name, subtitle };
}

// ---------------------------------------------------------------------------
// Canvas preview
// ---------------------------------------------------------------------------

/** Draw a card onto `canvas`, sized to `widthPx` CSS pixels (rendered at device pixel ratio). */
export async function renderCardToCanvas(
  canvas: HTMLCanvasElement,
  tpl: IdCardTemplate,
  card: CardContent,
  widthPx: number,
): Promise<void> {
  const [layers, texts] = await Promise.all([
    loadPreviewLayers(tpl),
    // Text problems must not blank the whole preview.
    layoutTexts(tpl, card).catch((e) => {
      console.error('ID card text layout failed', e);
      return { name: null, subtitle: null };
    }),
  ]);
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const pxPerPt = (widthPx / tpl.width) * dpr;
  canvas.width = Math.round(tpl.width * pxPerPt);
  canvas.height = Math.round(tpl.height * pxPerPt);
  canvas.style.width = `${widthPx}px`;
  canvas.style.height = `${(widthPx * tpl.height) / tpl.width}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(pxPerPt, 0, 0, pxPerPt, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, tpl.width, tpl.height);

  ctx.drawImage(layers.background, 0, 0, tpl.width, tpl.height);
  if (card.photo) {
    const r = computePhotoRect(tpl, card.photo, card.adjust);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, tpl.width, tpl.height);
    ctx.clip();
    ctx.drawImage(card.photo.bitmap, r.x, r.y, r.w, r.h);
    ctx.restore();
  }
  ctx.drawImage(layers.foreground, 0, 0, tpl.width, tpl.height);
  if (texts.name) fillTextOnCanvas(ctx, texts.name, tpl.name.rgb);
  if (texts.subtitle) fillTextOnCanvas(ctx, texts.subtitle, tpl.subtitle.rgb);
}

// ---------------------------------------------------------------------------
// PDF export
// ---------------------------------------------------------------------------

async function drawCardPage(
  lib: typeof import('pdf-lib'),
  doc: PDFDocumentType,
  tpl: IdCardTemplate,
  card: CardContent,
  layers: { bg: Awaited<ReturnType<PDFDocumentType['embedPdf']>>[number]; fg: Awaited<ReturnType<PDFDocumentType['embedPdf']>>[number] },
) {
  const { cmyk, pushGraphicsState, popGraphicsState, rectangle, clip, endPath } = lib;
  const page = doc.addPage([tpl.width, tpl.height]);
  const H = tpl.height;

  page.drawPage(layers.bg, { x: 0, y: 0, width: tpl.width, height: tpl.height });

  if (card.photo) {
    const image = await doc.embedPng(new Uint8Array(await card.photo.blob.arrayBuffer()));
    const r = computePhotoRect(tpl, card.photo, card.adjust);
    page.pushOperators(pushGraphicsState(), rectangle(0, 0, tpl.width, tpl.height), clip(), endPath());
    page.drawImage(image, { x: r.x, y: H - r.y - r.h, width: r.w, height: r.h });
    page.pushOperators(popGraphicsState());
  }

  page.drawPage(layers.fg, { x: 0, y: 0, width: tpl.width, height: tpl.height });

  const texts = await layoutTexts(tpl, card);
  const drawText = (t: PlacedText | null, slot: TemplateTextSlot) => {
    if (!t) return;
    page.drawSvgPath(toSvgPath(t), {
      x: t.x,
      y: H - t.baselineY,
      color: cmyk(slot.cmyk.c, slot.cmyk.m, slot.cmyk.y, slot.cmyk.k),
    });
  };
  drawText(texts.name, tpl.name);
  drawText(texts.subtitle, tpl.subtitle);
}

/** A4 sheet with 3 x 3 cards and crop marks, for office printers / cutters. */
async function imposeOnA4(lib: typeof import('pdf-lib'), cardsPdf: Uint8Array, tpl: IdCardTemplate, count: number) {
  const { PDFDocument, rgb } = lib;
  const out = await PDFDocument.create();
  const embedded = await out.embedPdf(cardsPdf, Array.from({ length: count }, (_, i) => i));
  const A4: [number, number] = [595.28, 841.89];
  const cols = 3;
  const rows = 3;
  const gap = 24;
  const gridW = cols * tpl.width + (cols - 1) * gap;
  const gridH = rows * tpl.height + (rows - 1) * gap;
  const left = (A4[0] - gridW) / 2;
  const top = (A4[1] - gridH) / 2;
  const markOffset = 3;
  const markLen = 8;
  const mark = { thickness: 0.25, color: rgb(0, 0, 0) };

  let page = out.addPage(A4);
  embedded.forEach((emb, i) => {
    const slot = i % (cols * rows);
    if (i > 0 && slot === 0) page = out.addPage(A4);
    const c = slot % cols;
    const r = Math.floor(slot / cols);
    const x = left + c * (tpl.width + gap);
    const y = A4[1] - top - (r + 1) * tpl.height - r * gap;
    page.drawPage(emb, { x, y, width: tpl.width, height: tpl.height });

    const x2 = x + tpl.width;
    const y2 = y + tpl.height;
    for (const cx of [x, x2]) {
      for (const cy of [y, y2]) {
        const hx = cx === x ? -1 : 1;
        const vy = cy === y ? -1 : 1;
        page.drawLine({ start: { x: cx + hx * markOffset, y: cy }, end: { x: cx + hx * (markOffset + markLen), y: cy }, ...mark });
        page.drawLine({ start: { x: cx, y: cy + vy * markOffset }, end: { x: cx, y: cy + vy * (markOffset + markLen) }, ...mark });
      }
    }
  });
  return out.save();
}

export async function buildIdCardsPdf(
  tpl: IdCardTemplate,
  cards: CardContent[],
  layout: PdfLayout,
  onProgress?: (done: number, total: number) => void,
): Promise<Uint8Array> {
  const lib = await import('pdf-lib');
  const doc = await lib.PDFDocument.create();
  doc.setTitle('ID Cards');
  doc.setCreator('NZSuite HR');
  doc.setProducer('NZSuite HR');

  const [bgBytes, fgBytes] = await Promise.all([fetchBytes(tpl.backgroundPdf), fetchBytes(tpl.foregroundPdf)]);
  // Embed the vector layers once; every card page references the same objects.
  const [bg] = await doc.embedPdf(bgBytes.slice(0));
  const [fg] = await doc.embedPdf(fgBytes.slice(0));

  for (let i = 0; i < cards.length; i++) {
    await drawCardPage(lib, doc, tpl, cards[i], { bg, fg });
    onProgress?.(i + 1, cards.length);
  }

  const bytes = await doc.save();
  if (layout === 'a4') return imposeOnA4(lib, bytes, tpl, cards.length);
  return bytes;
}

export function downloadPdf(bytes: Uint8Array, filename: string) {
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
