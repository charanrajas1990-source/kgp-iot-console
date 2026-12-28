/**
 * The page's Content-Security-Policy, in one place: CloudFront sends it in AWS (infra) and the local
 * production preview sends the same one, so the browser tests prove the app works under it.
 * `liveOrigin` is where the browser opens the live-update WebSocket.
 */
export function contentSecurityPolicy(liveOrigin: string): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    // React and Chart.js set element styles from script (allowed); no inline <style> or style="" in HTML.
    "style-src 'self'",
    // The background of the Map screen comes from OpenStreetMap; no device data is sent there.
    "img-src 'self' data: blob: https://tile.openstreetmap.org",
    "font-src 'self'",
    `connect-src 'self' ${liveOrigin}`,
    "manifest-src 'self'",
    "worker-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
}

/** Features the console never uses are off. The position is only for "Use my current location" on a device; the browser asks first. */
export const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(self), payment=(), usb=()';
