/** MQTT topic filter match for single-level wildcards (+). */
export function topicMatches(filter: string, topic: string): boolean {
  const f = filter.split('/');
  const t = topic.split('/');
  return f.length === t.length && f.every((p, i) => p === '+' || p === t[i]);
}
