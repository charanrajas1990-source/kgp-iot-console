import { PHOTO_MAX_BYTES, PHOTO_SMALL_MAX_BYTES, type PhotoInput } from '@kgp/shared';

/** Longest side of the photo on the device's page, and the side of the square one in lists. */
const FULL = 1280;
const SMALL = 200;
const bytes = (base64: string) => Math.floor((base64.length * 3) / 4);

async function open(file: File): Promise<{ img: CanvasImageSource; w: number; h: number; done: () => void }> {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  try { await img.decode(); } catch (e) { URL.revokeObjectURL(url); throw e; }
  return { img, w: img.naturalWidth, h: img.naturalHeight, done: () => URL.revokeObjectURL(url) };
}

/** Drawn again, so nothing but the picture is sent: a phone hides the place and time in its photos. */
function draw(img: CanvasImageSource, from: [number, number, number, number], w: number, h: number, max: number): string {
  for (let scale = 1; scale > 0.2; scale *= 0.8) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(h * scale));
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, ...from, 0, 0, c.width, c.height);
    for (const q of [0.82, 0.7, 0.55]) {
      const data = c.toDataURL('image/jpeg', q).split(',')[1] ?? '';
      if (data && bytes(data) <= max) return data;
    }
  }
  throw new Error('too large');
}

/** Two small JPEG pictures from the chosen file. Fails when the browser cannot read it as a picture. */
export async function shrinkPhoto(file: File): Promise<PhotoInput> {
  const { img, w, h, done } = await open(file);
  try {
    if (!w || !h) throw new Error('empty');
    const k = Math.min(1, FULL / Math.max(w, h));
    const side = Math.min(w, h);
    return {
      full: draw(img, [0, 0, w, h], w * k, h * k, PHOTO_MAX_BYTES),
      small: draw(img, [(w - side) / 2, (h - side) / 2, side, side], SMALL, SMALL, PHOTO_SMALL_MAX_BYTES),
    };
  } finally { done(); }
}
