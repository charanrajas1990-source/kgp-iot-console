/** Lambda entry: API Gateway WebSocket routes $connect, $disconnect and $default. */
import { handleWsEvent, type WsEvent } from './handlers.ts';
import { ApiGatewaySender } from './live-push.ts';
import { awsRuntime } from './runtime.ts';

let sender: ApiGatewaySender | undefined;

export const handler = async (event: WsEvent) => {
  const rt = await awsRuntime();
  sender ??= new ApiGatewaySender(process.env.WS_MANAGEMENT_URL!, rt.config.region);
  return handleWsEvent(rt, sender, event);
};
