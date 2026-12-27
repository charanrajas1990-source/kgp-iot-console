/** MQTT topic filter match for single-level wildcards (+). */
export function topicMatches(filter: string, topic: string): boolean {
  const f = filter.split('/');
  const t = topic.split('/');
  return f.length === t.length && f.every((p, i) => p === '+' || p === t[i]);
}

/** The console's own sign-in name on the broker. */
export const SERVER_USER = 'kgp-console-server';
/** The server says here that a device's password changed or the device was archived: its connection ends at once. */
export const SIGN_OUT_TOPIC = 'kgp-console/sign-out/';
