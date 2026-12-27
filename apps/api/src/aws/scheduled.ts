/** Lambda entry: EventBridge, once a minute. Stays about 55 seconds (see runScheduledWindow). */
import { runScheduledWindow } from './handlers.ts';
import { awsRuntime } from './runtime.ts';

export const handler = async () => {
  const rt = await awsRuntime();
  const r = await runScheduledWindow({ ...rt, email: rt.notifier.email, ...(rt.notifier.push ? { webPush: rt.notifier.push } : {}) }, { windowMs: 55_000 });
  console.log(JSON.stringify({ level: 'info', msg: 'scheduled window done', ...r }));
};
