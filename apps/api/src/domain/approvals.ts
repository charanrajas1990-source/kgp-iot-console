/**
 * Approvals (scope 8). Each of these actions has one function that checks everything and then asks
 * for the password. A request runs that function up to the password and stops there; an approval runs
 * the same function again from the start, as the person who asked, with their rights at that moment.
 */
import { randomBytes } from 'node:crypto';
import {
  APPROVAL_HOURS, APPROVAL_KINDS, can, formatDateTime, getType, type ApprovalDto, type ApprovalStatus, type Confirmation, type DeviceFile, type DeviceInput,
  type NoticesDto, type RebootManyInput, type UpdateInput, type UserInput,
} from '@kgp/shared';
import type { Approval } from '../store/approvals.ts';
import type { User } from '../store/users.ts';
import { listAlerts, problemOf, type AlertDeps } from './alerts.ts';
import { scheduleReboot, type AutomationDeps } from './automation.ts';
import { toPrincipal, type AuthedUser } from './auth.ts';
import { rebootCandidates, rebootMany } from './commands.ts';
import { ApprovalNeeded, ApprovedConfirmation, AskApproval, checkPassword, cleanReason, confirmingUser } from './confirm.ts';
import { createDevice, deleteDevice, importDevices } from './devices.ts';
import { ConflictError, ForbiddenError, InputError, NotFoundError } from './errors.ts';
import { planUpdate, startUpdate, type UpdateDeps } from './updates.ts';
import { createUser, updateUser, type UserDeps } from './users.ts';
import { orgOf } from './settings.ts';

export type ApprovalDeps = AutomationDeps & UpdateDeps & UserDeps & Pick<AlertDeps, 'push'>;
/** What telling people and expiry need. */
type TellDeps = Pick<AlertDeps, 'stores' | 'clock' | 'email' | 'push' | 'config' | 'log'>;

type SchedInput = { siteId?: string; typeKey?: string; at: string };
export type Work =
  | { kind: 'device.add'; input: DeviceInput }
  | { kind: 'device.import'; file: DeviceFile }
  | { kind: 'device.delete'; deviceId: string }
  | { kind: 'ota.push'; input: UpdateInput }
  | { kind: 'bulk.reboot'; input: Pick<RebootManyInput, 'siteId' | 'confirmCount'>; deviceIds?: string[] }
  | { kind: 'bulk.schedule'; input: SchedInput }
  | { kind: 'user.create'; input: UserInput }
  | { kind: 'user.role'; userId: string; input: Omit<UserInput, 'email'> };

const rid = () => randomBytes(9).toString('base64url');
const actorOf = (u: User): AuthedUser => toPrincipal(u);

/** Runs the action with `c` as its confirmation. Returns what to tell the person who asked. */
async function run(deps: ApprovalDeps, user: User, w: Work, c: Confirmation, approvalId?: string): Promise<{ text: string; id?: string }> {
  const actor = actorOf(user);
  switch (w.kind) {
    case 'device.add': {
      const d = await createDevice(deps, actor, { ...w.input, confirm: c });
      return { text: `${d!.name} was added.`, id: d!.id };
    }
    case 'device.import': {
      const r = await importDevices(deps, actor, w.file, false, c);
      const bad = r.rows.filter((x) => x.errors.length);
      if (r.created < r.total) throw new InputError([`${r.created} of ${r.total} devices were added.`, ...bad.slice(0, 5).map((x) => `Row ${x.row}: ${x.errors[0]}`)]);
      return { text: `${r.created} devices were added.` };
    }
    case 'device.delete': await deleteDevice(deps, actor, w.deviceId, c); return { text: 'The device was deleted.' };
    case 'ota.push': {
      const j = await startUpdate(deps, user, w.input, c, approvalId);
      return { text: `The update started on ${j.total} ${j.total === 1 ? 'device' : 'devices'}.`, id: j.id };
    }
    case 'bulk.reboot': {
      const r = await rebootMany(deps, user, { ...w.input, password: c.password, reason: c.reason }, { confirm: c, ...(w.deviceIds ? { only: w.deviceIds } : {}) });
      return { text: `The reboot started on ${r.requested} ${r.requested === 1 ? 'device' : 'devices'}.` };
    }
    case 'bulk.schedule': {
      const r = await scheduleReboot(deps, user, { ...w.input, confirm: c });
      return { text: `The reboot is set for ${formatDateTime(r.at)}.`, id: r.id };
    }
    case 'user.create': {
      const r = await createUser(deps, actor, w.input, c);
      // The one-time password is shown to nobody here: the person who asked makes a new one when they need it.
      return { text: `${r.user.name} was added. Use "Reset password" on the Users page to get their one-time password.`, id: r.user.id };
    }
    case 'user.role': {
      const u = await updateUser(deps, actor, w.userId, w.input, c);
      return { text: `${u.name} now has the role ${u.role}.`, id: u.id };
    }
  }
}

/** What the approver reads before deciding. */
async function describe(deps: ApprovalDeps, user: User, w: Work): Promise<{ title: string; details: Approval['details']; siteIds: string[] | '*'; work: Work }> {
  const sites = new Map((await deps.stores.sites.list()).map((s) => [s.id, s.name]));
  const site = (id: string) => sites.get(id) ?? id;
  const type = (k: string) => getType(k)?.label ?? k;
  const names = (l: string[]) => (l.length > 60 ? `${l.slice(0, 60).join(', ')} and ${l.length - 60} more` : l.join(', '));
  const L = (label: string, value: string | undefined) => (value ? [{ label, value }] : []);
  switch (w.kind) {
    case 'device.add': return {
      title: `Add ${w.input.name.trim()}`, siteIds: [w.input.siteId], work: w,
      details: [...L('Device', w.input.name.trim()), ...L('Device ID', w.input.slug?.trim()), ...L('Type', type(w.input.typeKey)), ...L('Location', site(w.input.siteId)), ...(typeof w.input.lat === 'number' && typeof w.input.lng === 'number' ? L('Map position', `${w.input.lat}, ${w.input.lng}`) : []), ...L('Vendor', w.input.vendor?.trim()), ...L('Connectivity', w.input.network)],
    };
    case 'device.import': return {
      title: `Add ${w.file.devices.length} devices from a file`, siteIds: '*', work: w,
      details: [{ label: 'Devices', value: names(w.file.devices.map((d) => `${d.name} (${d.site})`)) }],
    };
    case 'device.delete': {
      const d = (await deps.stores.devices.getMeta(w.deviceId))!;
      return { title: `Delete ${d.name}`, siteIds: [d.siteId], work: w, details: [...L('Device', d.name), ...L('Device ID', d.slug), ...L('Type', type(d.typeKey)), ...L('Location', site(d.siteId))] };
    }
    case 'ota.push': {
      const { f, chosen, test } = await planUpdate(deps, user, w.input);
      // Fixed to the devices seen now: one added later is not updated without anyone agreeing.
      const work: Work = { ...w, input: { ...w.input, target: { deviceIds: chosen.map((x) => x.d.device.id) } } };
      return {
        title: `Update ${chosen.length} ${chosen.length === 1 ? 'device' : 'devices'} to ${type(f.typeKey)} ${f.version}`, siteIds: [...new Set(chosen.map((x) => x.d.device.siteId))], work,
        details: [...L('Firmware', `${type(f.typeKey)} ${f.version}`), ...L('What changed', f.notes), ...L('Devices', names(chosen.map((x) => `${x.d.device.name} (${x.siteName})`))),
          ...L('First as a test', test.size ? names(chosen.filter((x) => test.has(x.d.device.id)).map((x) => x.d.device.name)) : undefined), ...L('Waiting limit', `${w.input.waitMin} minutes per device`)],
      };
    }
    case 'bulk.reboot': {
      const list = await rebootCandidates(deps, user, w.input.siteId);
      return {
        title: `Reboot ${list.length} devices`, siteIds: [...new Set(list.map((d) => d.device.siteId))], work: { ...w, deviceIds: list.map((d) => d.device.id) },
        details: [{ label: 'Devices', value: names(list.map((d) => `${d.device.name} (${site(d.device.siteId)})`)) }],
      };
    }
    case 'bulk.schedule': return {
      title: `Reboot many devices at ${formatDateTime(w.input.at)}`, siteIds: w.input.siteId ? [w.input.siteId] : '*', work: w,
      details: [...L('When', formatDateTime(w.input.at)), ...L('Location', w.input.siteId ? site(w.input.siteId) : 'All'), ...L('Type', w.input.typeKey ? type(w.input.typeKey) : 'All')],
    };
    case 'user.create': case 'user.role': {
      const i = w.input;
      const prev = w.kind === 'user.role' ? await deps.stores.users.get(w.userId) : null;
      const reach = i.role === 'Admin' || i.siteIds === '*' ? 'Every location' : i.role === 'Vendor' ? 'The company’s devices'
        : [names((i.siteIds as string[]).map(site)), i.deviceIds?.length ? `${i.deviceIds.length} chosen devices` : ''].filter(Boolean).join(', ');
      return {
        title: prev ? `Change ${prev.name} from ${prev.role} to ${i.role}` : `Add ${i.name.trim()} as ${i.role}`, siteIds: '*', work: w,
        details: [...L('Person', i.name.trim()), ...L('Email', prev?.email ?? (i as UserInput).email?.trim()), ...L('Role', prev ? `${prev.role} → ${i.role}` : i.role), ...L('Vendor company', i.vendor?.trim()), ...L('Reaches', reach)],
      };
    }
  }
}

const audit = (deps: TellDeps, by: { id: string; name: string } | undefined, action: string, a: Approval, detail: string, result: 'ok' | 'failed' | 'denied' = 'ok', reason?: string) => deps.stores.audit.append({
  id: rid(), at: deps.clock().toISOString(), ...(by ? { userId: by.id, userName: by.name } : {}), action, result, detail: `${a.title}${detail ? `: ${detail}` : ''} (${a.id})`.slice(0, 1000), ...(reason ? { reason } : {}),
});

const reaches = (u: User, a: Pick<Approval, 'siteIds'>) => can(toPrincipal(u), 'approve') && (u.siteIds === '*' || (a.siteIds !== '*' && a.siteIds.every((s) => (u.siteIds as string[]).includes(s))));
const approversOf = async (deps: TellDeps, a: Pick<Approval, 'siteIds'>) => (await deps.stores.users.list()).filter((u) => !u.disabledAt && reaches(u, a));

async function tell(deps: TellDeps, to: User[], a: Approval, title: string, body: string): Promise<void> {
  if (!to.length) return;
  await deps.push?.send(to.map((u) => u.id), { title, body, url: `/approvals/${a.id}`, tag: a.id }).catch((e: Error) => deps.log?.(`push failed: ${e.message}`));
  if (!deps.email.configured) return;
  const org = orgOf(await deps.stores.settings.get());
  await deps.email.send({ to: to.map((u) => u.email), subject: `${title}: ${a.title}`.replace(/[\r\n]+/g, ' ').slice(0, 200), text: [`${org.name} console`, '', body, '', ...a.details.map((d) => `${d.label}: ${d.value}`), '', `Open: ${deps.config.webOrigin}/approvals/${a.id}`].join('\n') })
    .catch((e: Error) => deps.log?.(`approval email failed: ${e.message}`));
}

/** Instead of running the action: checks everything, then keeps it as a request (APR-01, APR-02). */
export async function submit(deps: ApprovalDeps, user: User, work: Work, c: Confirmation | undefined): Promise<ApprovalDto> {
  let reason: string;
  try {
    await run(deps, await confirmingUser(deps.stores, user.id), work, new AskApproval(c?.password ?? '', c?.reason ?? ''));
    throw new Error('This action ran without asking for a confirmation.');
  } catch (err) {
    if (!(err instanceof ApprovalNeeded)) throw err;
    reason = err.reason;
  }
  const now = deps.clock();
  const d = await describe(deps, user, work);
  const a: Approval = {
    id: `apr_${rid()}`, kind: work.kind, status: 'pending', title: d.title.slice(0, 300), details: d.details, work: JSON.stringify(d.work), siteIds: d.siteIds, reason,
    requestedById: user.id, requestedByName: user.name, requestedAt: now.toISOString(), expiresAt: new Date(now.getTime() + APPROVAL_HOURS * 3600_000).toISOString(),
  };
  await deps.stores.approvals.put(a);
  await audit(deps, user, 'Approval requested', a, '', 'ok', reason);
  const approvers = await approversOf(deps, a);
  const others = approvers.filter((u) => u.id !== user.id);
  await tell(deps, others.length ? others : approvers, a, 'Approval needed', `${user.name} asks: ${a.title}. Reason: ${reason}`);
  return dto(a, user, others.length > 0);
}

function dto(a: Approval, viewer: User, otherAdmin: boolean): ApprovalDto {
  const mine = a.requestedById === viewer.id;
  const ownBlocked = mine && otherAdmin;
  const could = a.status === 'pending' && reaches(viewer, a);
  return {
    id: a.id, kind: a.kind, kindLabel: APPROVAL_KINDS[a.kind], status: a.status, title: a.title, details: a.details, reason: a.reason, requestedById: a.requestedById, requestedByName: a.requestedByName,
    requestedAt: a.requestedAt, expiresAt: a.expiresAt, mine, mayDecide: could && !ownBlocked, ...(could && ownBlocked ? { whyNot: 'Another Admin must decide your own request.' } : {}),
    ...(a.decidedByName ? { decidedByName: a.decidedByName } : {}), ...(a.decidedAt ? { decidedAt: a.decidedAt } : {}), ...(a.decisionNote ? { decisionNote: a.decisionNote } : {}),
    ...(a.outcome ? { outcome: a.outcome } : {}), ...(a.outcomeText ? { outcomeText: a.outcomeText } : {}), ...(a.outcomeId ? { outcomeId: a.outcomeId } : {}),
  };
}
const visible = (a: Approval, u: User) => a.requestedById === u.id || reaches(u, a);
const otherAdminFor = async (deps: ApprovalDeps, a: Approval) => (await approversOf(deps, a)).some((u) => u.id !== a.requestedById);

export async function listApprovals(deps: ApprovalDeps, user: User, status: ApprovalStatus): Promise<ApprovalDto[]> {
  await expireApprovals(deps);
  const list = (await deps.stores.approvals.list(status)).filter((a) => visible(a, user));
  return Promise.all(list.map(async (a) => dto(a, user, a.requestedById === user.id && a.status === 'pending' ? await otherAdminFor(deps, a) : false)));
}

export async function getApproval(deps: ApprovalDeps, user: User, id: string): Promise<ApprovalDto> {
  const a = await deps.stores.approvals.get(id);
  if (!a || !visible(a, user)) throw new NotFoundError('This request does not exist, or it is not for you.');
  if (a.requestedById === user.id && a.status !== 'pending' && !a.seenAt) await deps.stores.approvals.markSeen(id, deps.clock().toISOString());
  return dto(a, user, await otherAdminFor(deps, a));
}

export async function decide(deps: ApprovalDeps, user: User, id: string, input: { approve: true; password: string } | { approve: false; reason: string }): Promise<ApprovalDto> {
  await expireApprovals(deps);
  const a = await deps.stores.approvals.get(id);
  if (!a || !visible(a, user)) throw new NotFoundError('This request does not exist, or it is not for you.');
  if (!reaches(user, a)) throw new ForbiddenError('Only an Admin can decide this request.');
  if (a.requestedById === user.id && (await otherAdminFor(deps, a))) throw new ForbiddenError('You cannot decide your own request while another Admin is available.');
  if (a.status !== 'pending') throw new ConflictError(a.status === 'expired' ? 'This request has expired.' : `This request was already ${a.status}${a.decidedByName ? ` by ${a.decidedByName}` : ''}.`);
  const at = deps.clock().toISOString();
  const by = { id: user.id, name: user.name, at };
  const requester = await deps.stores.users.get(a.requestedById);
  const asker = requester && !requester.disabledAt ? [requester] : [];

  if (!input.approve) {
    const note = cleanReason(input.reason);
    const done = await deps.stores.approvals.decide(id, 'rejected', { ...by, note });
    if (!done) throw new ConflictError('Someone else has just decided this request.');
    await audit(deps, user, 'Approval rejected', done, '', 'ok', note);
    if (user.id !== a.requestedById) await tell(deps, asker, done, 'Request rejected', `${user.name} rejected it: ${note}`);
    return dto(done, user, false);
  }

  await checkPassword(deps, await confirmingUser(deps.stores, user.id), input.password, { action: 'Approval', reason: a.reason }, 'Nothing was approved.');
  const done = await deps.stores.approvals.decide(id, 'approved', by);
  if (!done) throw new ConflictError('Someone else has just decided this request.');
  await audit(deps, user, 'Approval given', done, `asked by ${a.requestedByName}`, 'ok', a.reason);
  let outcome: { ok: boolean; text: string; id?: string };
  try {
    if (!asker[0]) throw new ForbiddenError(`${a.requestedByName}’s account is turned off, so nothing was done.`);
    outcome = { ok: true, ...(await run(deps, asker[0], JSON.parse(a.work) as Work, new ApprovedConfirmation(a.reason), a.id)) };
  } catch (err) {
    const known = err instanceof InputError ? err.errors.join(' ') : err instanceof ConflictError || err instanceof ForbiddenError || err instanceof NotFoundError ? err.message : undefined;
    if (!known) deps.log?.(`approved action ${a.id} failed: ${(err as Error).message}`);
    outcome = { ok: false, text: known ?? 'It could not be done because of a problem on the server.' };
  }
  await deps.stores.approvals.setOutcome(id, outcome.ok ? 'done' : 'failed', outcome.text, outcome.id);
  await audit(deps, asker[0] ?? user, 'Approved action', done, outcome.text, outcome.ok ? 'ok' : 'failed', a.reason);
  if (user.id !== a.requestedById) await tell(deps, asker, done, outcome.ok ? 'Request approved' : 'Approved, but it did not work', `${user.name} approved it. ${outcome.text}`);
  return dto((await deps.stores.approvals.get(id))!, user, false);
}

/** Requests nobody decided in time (APR-07). Nothing runs. */
export async function expireApprovals(deps: TellDeps): Promise<number> {
  const now = deps.clock().toISOString();
  let n = 0;
  for (const a of (await deps.stores.approvals.list('pending', 1000)).filter((x) => x.expiresAt <= now)) {
    const done = await deps.stores.approvals.decide(a.id, 'expired', { at: now });
    if (!done) continue;
    n++;
    await audit(deps, undefined, 'Approval expired', done, `asked by ${a.requestedByName}, not decided within ${APPROVAL_HOURS} hours`);
    const u = await deps.stores.users.get(a.requestedById);
    if (u && !u.disabledAt) await tell(deps, [u], done, 'Request expired', `Nobody decided it within ${APPROVAL_HOURS} hours, so nothing was done. Ask again if it is still needed.`);
  }
  return n;
}

/** What the bell shows this person. */
export async function notices(deps: ApprovalDeps, user: User): Promise<NoticesDto> {
  const since = new Date(deps.clock().getTime() - 14 * 86_400_000).toISOString();
  const page = await listAlerts(deps, toPrincipal(user), { status: 'unacknowledged', page: 1, pageSize: 5, days: 30 });
  const pending = (await deps.stores.approvals.list('pending')).filter((a) => reaches(user, a) && a.expiresAt > deps.clock().toISOString());
  const forMe: Approval[] = [];
  for (const a of pending) if (a.requestedById !== user.id || !(await otherAdminFor(deps, a))) forMe.push(a);
  const decided = (await Promise.all((['approved', 'rejected', 'expired'] as const).map((s) => deps.stores.approvals.list(s)))).flat()
    .filter((a) => a.requestedById === user.id && a.decidedById !== user.id && !a.seenAt && (a.decidedAt ?? '') > since).sort((x, y) => (y.decidedAt ?? '').localeCompare(x.decidedAt ?? ''));
  return {
    alerts: page.alerts.map((x) => ({ id: x.id, deviceId: x.deviceId, deviceName: x.deviceName, text: problemOf(x), at: x.openedAt })), alertCount: page.total,
    approvals: forMe.slice(0, 5).map((a) => ({ id: a.id, title: a.title, requestedByName: a.requestedByName, at: a.requestedAt })),
    results: decided.slice(0, 5).map((a) => ({ id: a.id, title: a.title, status: a.status, at: a.decidedAt!, ...(a.outcome ? { outcome: a.outcome } : {}) })),
    count: page.total + forMe.length + decided.length,
  };
}
