/** Photos of devices: made small by the browser before they are sent, in two sizes. */
export const PHOTO_MAX_BYTES = 250 * 1024;
export const PHOTO_SMALL_MAX_BYTES = 30 * 1024;
export type PhotoSize = 'full' | 'small';
export interface PhotoInput { full: string; small: string }

/** Address of the photo below /api, or undefined without one. It changes with every new photo. */
export const photoPath = (d: { id: string; photoAt?: string | undefined }, size: PhotoSize): string | undefined =>
  d.photoAt ? `/devices/${encodeURIComponent(d.id)}/photo?size=${size}&v=${encodeURIComponent(d.photoAt)}` : undefined;
