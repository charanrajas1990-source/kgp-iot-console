import { DEVICE_TYPES } from './device-types.ts';

/**
 * Suggests a device type for an unregistered device from the reading names it sent.
 * Picks the type whose metrics cover the most keys, and only when the match is clear.
 */
export function guessType(values: Record<string, unknown>): string | undefined {
  const keys = Object.keys(values);
  if (keys.length === 0) return undefined;
  let best: { key: string; score: number } | undefined;
  let tie = false;
  for (const t of Object.values(DEVICE_TYPES)) {
    const metricKeys = new Set(t.metrics.map((m) => m.key));
    const hits = keys.filter((k) => metricKeys.has(k)).length;
    if (hits === 0) continue;
    // Reward covering the message, penalise types with many readings the message lacks.
    const score = hits / keys.length - (metricKeys.size - hits) / (metricKeys.size * 4);
    if (!best || score > best.score + 1e-9) { best = { key: t.key, score }; tie = false; }
    else if (Math.abs(score - best.score) < 1e-9) tie = true;
  }
  return best && !tie && best.score >= 0.5 ? best.key : undefined;
}

/** Turns a slug back into the uppercase style the client uses for names: ohss-tank → OHSS-TANK. */
export function nameFromSlug(slug: string): string {
  return slug.toUpperCase().replace(/_/g, '-');
}
