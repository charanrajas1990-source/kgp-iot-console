/** Lambda entry: invoked by the IoT rules for telemetry and device replies. */
import { handleIotMessage, type IotRuleEvent } from './handlers.ts';
import { awsRuntime } from './runtime.ts';

export const handler = async (event: IotRuleEvent) => {
  const rt = await awsRuntime();
  await handleIotMessage({ ...rt, email: rt.notifier.email, ...(rt.notifier.push ? { webPush: rt.notifier.push } : {}) }, event);
};
