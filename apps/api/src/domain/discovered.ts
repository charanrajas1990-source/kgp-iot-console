import { randomBytes } from 'node:crypto';
import { can, guessType, nameFromSlug, telemetryTopic, type DiscoveredDto } from '@kgp/shared';
import type { AuthedUser } from './auth.ts';
import type { DomainDeps } from './devices.ts';
import { ForbiddenError, NotFoundError } from './errors.ts';

function suggestions(body: string, slug: string): Pick<DiscoveredDto, 'suggestedType' | 'suggestedName'> {
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { parsed = undefined; }
  const obj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  const values = obj.values && typeof obj.values === 'object' ? (obj.values as Record<string, unknown>) : {};
  const type = guessType(values);
  const named = typeof obj.device === 'string' && /^[^\u0000-\u001f<>]{1,80}$/.test(obj.device) ? obj.device : nameFromSlug(slug);
  return { ...(type ? { suggestedType: type } : {}), suggestedName: named };
}

export async function listDiscovered(deps: DomainDeps, actor: AuthedUser): Promise<DiscoveredDto[]> {
  if (!can(actor, 'manageDevices')) throw new ForbiddenError('Only an Admin can see discovered devices.');
  const list = await deps.stores.discovered.list();
  return list
    .map((d) => ({ ...d, topic: telemetryTopic(d.slug), ...suggestions(d.lastBody, d.slug) }))
    .sort((a, b) => (a.status === b.status ? b.lastSeenAt.localeCompare(a.lastSeenAt) : a.status === 'new' ? -1 : 1));
}

export async function setDiscoveredStatus(deps: DomainDeps, actor: AuthedUser, slug: string, status: 'new' | 'ignored'): Promise<void> {
  if (!can(actor, 'manageDevices')) throw new ForbiddenError('Only an Admin can change discovered devices.');
  if (!(await deps.stores.discovered.setStatus(slug, status))) throw new NotFoundError('This discovered device is no longer in the list.');
  await deps.stores.audit.append({
    id: randomBytes(9).toString('base64url'), at: deps.clock().toISOString(), userId: actor.id, userName: actor.name,
    action: status === 'ignored' ? 'Discovered device ignored' : 'Discovered device un-ignored', result: 'ok', detail: telemetryTopic(slug),
  });
}
