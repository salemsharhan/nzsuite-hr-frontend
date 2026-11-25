/**
 * Photo preparation for ID cards: background removal and cropping to the person.
 *
 * Background removal uses the remove.bg API through the `remove-photo-background`
 * edge function (the API key stays on the server). remove.bg returns the same photo,
 * same size, with a transparent background, at full resolution.
 */
import { supabase, SUPABASE_ANON_KEY, SUPABASE_URL } from '../../services/supabase';

/** Longest side of the photo we work with. Enough for >800 dpi on the card. */
const WORK_MAX_SIDE = 2400;
/** Longest side of the final cut-out embedded in the PDF. */
const OUTPUT_MAX_SIDE = 2000;

export interface PhotoEdges {
  left: boolean;
  right: boolean;
  bottom: boolean;
}

export interface PreparedPhoto {
  /** Transparent PNG, cropped to the person. */
  blob: Blob;
  bitmap: ImageBitmap;
  width: number;
  height: number;
  /** Which sides of the original photo the person runs into (e.g. shoulders cut by the frame). */
  touches: PhotoEdges;
}

export type ProgressFn = (message: string, ratio?: number) => void;

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, Array.from(buf.subarray(i, i + 0x8000)));
  }
  return btoa(bin);
}

function tokenIsFresh(token: string | null): token is string {
  if (!token || token.split('.').length !== 3) return false;
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    // Must be a user token (not the anon key) with at least a minute left.
    return !!payload.sub && typeof payload.exp === 'number' && payload.exp * 1000 > Date.now() + 60_000;
  } catch {
    return false;
  }
}

/**
 * The signed-in user's access token. Read from storage first (like services/api.ts),
 * because supabase.auth.getSession() can wait forever on the auth lock in this app.
 */
async function getAccessToken(): Promise<string> {
  const stored = sessionStorage.getItem('access_token') || localStorage.getItem('access_token');
  if (tokenIsFresh(stored)) return stored;
  const session = await Promise.race([
    supabase.auth.getSession().then(({ data }) => data.session),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 5_000)),
  ]);
  if (session?.access_token) return session.access_token;
  throw new Error('Your session has expired. Refresh the page or sign in again.');
}

/** Send the photo to remove.bg (via the edge function) and get back the cut-out. */
async function removeBgCutout(canvas: HTMLCanvasElement): Promise<{ bitmap: ImageBitmap; preview: boolean }> {
  // High-quality JPEG keeps the upload small; remove.bg keeps the original colours.
  const jpeg = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('JPEG encoding failed'))), 'image/jpeg', 0.95),
  );
  const token = await getAccessToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  let res: Response;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/remove-photo-background`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ image_base64: await blobToBase64(jpeg), mime_type: 'image/jpeg' }),
    });
  } catch (e: any) {
    throw new Error(e?.name === 'AbortError' ? 'remove.bg did not answer in time. Retry.' : `Network error: ${e?.message || e}`);
  } finally {
    clearTimeout(timer);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || data?.message || `Background removal failed (${res.status})`);
  if (!data?.image_base64) throw new Error(data?.error || 'remove.bg returned no image');
  const bytes = Uint8Array.from(atob(data.image_base64), (c) => c.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  return { bitmap, preview: !!data.preview };
}

async function loadBitmap(source: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(source, { imageOrientation: 'from-image' });
  } catch {
    return await createImageBitmap(source);
  }
}

function makeCanvas(w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas is not available');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
}

/** Bounding box of pixels with alpha above the threshold. */
function alphaBounds(data: Uint8ClampedArray, w: number, h: number, threshold = 12) {
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (data[row + x * 4 + 3] > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/**
 * Remove stray patches the model kept (bits of wall, chairs, objects behind the
 * person): keep only the main subject (largest connected region, plus any region at
 * least 20% of its size), with a small margin so soft hair edges survive.
 */
function keepMainSubject(alpha: Uint8ClampedArray, w: number, h: number) {
  const GRID = 480;
  const s = Math.min(1, GRID / Math.max(w, h));
  const gw = Math.max(1, Math.round(w * s));
  const gh = Math.max(1, Math.round(h * s));
  const solid = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    const y = Math.min(h - 1, Math.floor((gy + 0.5) / s));
    for (let gx = 0; gx < gw; gx++) {
      const x = Math.min(w - 1, Math.floor((gx + 0.5) / s));
      solid[gy * gw + gx] = alpha[(y * w + x) * 4 + 3] > 128 ? 1 : 0;
    }
  }

  const label = new Int32Array(gw * gh);
  const sizes: number[] = [0];
  const stack: number[] = [];
  for (let i = 0; i < solid.length; i++) {
    if (!solid[i] || label[i]) continue;
    const id = sizes.length;
    let size = 0;
    stack.push(i);
    label[i] = id;
    while (stack.length) {
      const p = stack.pop()!;
      size++;
      const px = p % gw;
      const py = (p - px) / gw;
      const n = [px > 0 ? p - 1 : -1, px < gw - 1 ? p + 1 : -1, py > 0 ? p - gw : -1, py < gh - 1 ? p + gw : -1];
      for (const q of n) {
        if (q >= 0 && solid[q] && !label[q]) {
          label[q] = id;
          stack.push(q);
        }
      }
    }
    sizes.push(size);
  }
  if (sizes.length <= 2) return; // nothing or a single region: nothing to clean
  const largest = Math.max(...sizes);
  const keepIds = new Set(sizes.map((sz, id) => (id > 0 && sz >= largest * 0.2 ? id : -1)).filter((id) => id > 0));

  // Keep-mask with a 3-cell margin around kept regions (soft edges / hair live there).
  let keep = new Uint8Array(gw * gh);
  for (let i = 0; i < keep.length; i++) keep[i] = keepIds.has(label[i]) ? 1 : 0;
  for (let pass = 0; pass < 3; pass++) {
    const next = keep.slice();
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const i = y * gw + x;
        if (keep[i]) continue;
        if ((x > 0 && keep[i - 1]) || (x < gw - 1 && keep[i + 1]) || (y > 0 && keep[i - gw]) || (y < gh - 1 && keep[i + gw])) next[i] = 1;
      }
    }
    keep = next;
  }
  // Pixels inside the margin but belonging to a dropped region are removed too.
  for (let i = 0; i < keep.length; i++) {
    if (label[i] && !keepIds.has(label[i])) keep[i] = 0;
  }

  for (let y = 0; y < h; y++) {
    const gy = Math.min(gh - 1, Math.floor(y * s));
    for (let x = 0; x < w; x++) {
      const gx = Math.min(gw - 1, Math.floor(x * s));
      if (!keep[gy * gw + gx]) alpha[(y * w + x) * 4 + 3] = 0;
    }
  }
}

export async function fetchImageBlob(url: string): Promise<Blob> {
  if (url.startsWith('data:')) return (await fetch(url)).blob();
  const res = await fetch(url, { mode: 'cors', cache: 'no-cache' });
  if (!res.ok) throw new Error(`Could not download photo (${res.status})`);
  return res.blob();
}

/**
 * Remove the background (optional) and crop to the person.
 * Returns a transparent PNG ready for the card.
 */
export async function preparePhoto(
  source: Blob,
  opts: { removeBackground: boolean; onProgress?: ProgressFn },
): Promise<PreparedPhoto> {
  const original = await loadBitmap(source);
  const fit = Math.min(1, WORK_MAX_SIDE / Math.max(original.width, original.height));
  const w = Math.round(original.width * fit);
  const h = Math.round(original.height * fit);
  const { canvas, ctx } = makeCanvas(w, h);
  ctx.drawImage(original, 0, 0, w, h);
  original.close();

  if (opts.removeBackground) {
    opts.onProgress?.('removing-background');
    const t0 = performance.now();
    const cutout = await removeBgCutout(canvas);
    console.info(
      `[id-cards] remove.bg replied in ${Math.round(performance.now() - t0)} ms` +
        ` (${cutout.preview ? 'free preview, used as mask' : 'full resolution'}, input ${w}x${h})`,
    );
    opts.onProgress?.('finishing');
    // Let the "finishing" label paint before the pixel work starts.
    await new Promise((r) => setTimeout(r, 0));
    const t1 = performance.now();
    if (cutout.preview) {
      // Free low-res preview: use only its transparency, on the original full-res pixels.
      const { ctx: mctx } = makeCanvas(w, h);
      mctx.drawImage(cutout.bitmap, 0, 0, w, h);
      const mask = mctx.getImageData(0, 0, w, h).data;
      const px = ctx.getImageData(0, 0, w, h);
      for (let i = 3; i < px.data.length; i += 4) px.data[i] = mask[i];
      ctx.putImageData(px, 0, 0);
    } else {
      // Full-resolution result: same size as the input (crop disabled), used as-is.
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(cutout.bitmap, 0, 0, w, h);
    }
    cutout.bitmap.close();
    const pixels = ctx.getImageData(0, 0, w, h);
    keepMainSubject(pixels.data, w, h);
    ctx.putImageData(pixels, 0, 0);
    console.info(`[id-cards] cut-out clean-up took ${Math.round(performance.now() - t1)} ms`);
  }

  // Crop to the visible person (whole image when it has no transparency).
  const data = ctx.getImageData(0, 0, w, h).data;
  const box = alphaBounds(data, w, h) ?? { x: 0, y: 0, w, h };
  const edge = Math.max(2, Math.round(Math.max(w, h) * 0.004));
  const touches: PhotoEdges = {
    left: box.x <= edge,
    right: box.x + box.w >= w - edge,
    bottom: box.y + box.h >= h - edge,
  };
  const out = Math.min(1, OUTPUT_MAX_SIDE / Math.max(box.w, box.h));
  const ow = Math.max(1, Math.round(box.w * out));
  const oh = Math.max(1, Math.round(box.h * out));
  const { canvas: outCanvas, ctx: octx } = makeCanvas(ow, oh);
  octx.drawImage(canvas, box.x, box.y, box.w, box.h, 0, 0, ow, oh);

  const blob = await new Promise<Blob>((resolve, reject) =>
    outCanvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encoding failed'))), 'image/png'),
  );
  const bitmap = await createImageBitmap(outCanvas);
  return { blob, bitmap, width: ow, height: oh, touches };
}
