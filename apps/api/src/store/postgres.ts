/**
 * The same five tables on PostgreSQL (client scope 11 and 13: Supabase, Mumbai).
 *
 * Every repository asks the database through a small set of commands (get, put, update, delete, query,
 * batches) with conditions. This file answers those commands on PostgreSQL, so the console's rules are
 * written once and tested on both. Each row holds one record as JSON, with its keys as real, indexed
 * columns; that is also how readings of different device types keep their own parameters (scope 11.3).
 *
 * A conditional write is safe without a transaction: a row carries a revision number, and the write
 * only happens if the revision is still the one the condition was checked on; otherwise it starts again.
 * That also works behind Supabase's transaction pooler.
 */
import { readFileSync } from 'node:fs';
import {
  BatchGetCommand, BatchWriteCommand, DeleteCommand, GetCommand, PutCommand, QueryCommand, ScanCommand, UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import pg from 'pg';
import { SUPABASE_CA } from './supabase-ca.ts';
import { TABLE_DEFS } from './tables.ts';
import type { TableNames } from './db.ts';

/** What this file needs from a PostgreSQL driver. */
export interface Sql {
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;
  end(): Promise<void>;
}
type Row = Record<string, unknown>;
type Names = Record<string, string> | undefined;

/** The error the repositories already understand. */
export class ConditionalCheckFailedException extends Error {
  override name = 'ConditionalCheckFailedException';
  constructor() { super('The conditional request failed'); }
}

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Outside this computer the connection is always encrypted, and the server's certificate is checked. */
export function connectPostgres(url: string, opts: { caFile?: string; max?: number } = {}): Sql {
  const u = new URL(url);
  u.searchParams.delete('sslmode');
  const ca = opts.caFile ? readFileSync(opts.caFile, 'utf8') : /\.supabase\.(com|co)$/.test(u.hostname) ? SUPABASE_CA : undefined;
  const pool = new pg.Pool({
    connectionString: u.toString(), max: opts.max ?? 20, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000, keepAlive: true,
    ...(LOCAL.has(u.hostname) ? {} : { ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) } }),
  });
  pool.on('error', () => undefined); // a dropped idle connection is replaced at the next query
  return {
    query: async (text, params) => { const r = await pool.query(text, params as unknown[]); return { rows: r.rows as Row[], rowCount: r.rowCount ?? 0 }; },
    end: () => pool.end(),
  };
}

// ---------------------------------------------------------------- values

const BIN = '$bin';
/** To JSON text: binary data as base64; the one character PostgreSQL cannot store is replaced. */
export function toJson(v: Row): string {
  const walk = (x: unknown): unknown => {
    if (x instanceof Uint8Array) return { [BIN]: Buffer.from(x).toString('base64') };
    if (typeof x === 'string') return x.includes('\u0000') ? x.replaceAll('\u0000', '�') : x;
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).filter(([, y]) => y !== undefined).map(([k, y]) => [k, walk(y)]));
    return x;
  };
  return JSON.stringify(walk(v));
}
function fromDb(v: unknown): Row {
  const walk = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === 'object') {
      const o = x as Row;
      if (typeof o[BIN] === 'string' && Object.keys(o).length === 1) return new Uint8Array(Buffer.from(o[BIN], 'base64'));
      for (const k of Object.keys(o)) o[k] = walk(o[k]);
    }
    return x;
  };
  return walk(typeof v === 'string' ? JSON.parse(v) : v) as Row;
}

// ---------------------------------------------------------------- expressions

type Token = { t: 'name' | 'value' | 'op' | 'word'; v: string };
function tokens(s: string): Token[] {
  const out: Token[] = [];
  const re = /\s*(?:(:\w+)|(#?\w+(?:\.#?\w+)*)|(<=|>=|<>|[=<>(),+-]))/gy;
  while (re.lastIndex < s.length) {
    const at = re.lastIndex;
    const m = re.exec(s);
    if (!m) { if (!s.slice(at).trim()) break; throw new Error(`Expression not understood: ${s}`); }
    if (m[1]) out.push({ t: 'value', v: m[1] });
    else if (m[2]) out.push({ t: /^(AND|OR|NOT|BETWEEN|IN|SET|ADD|REMOVE)$/i.test(m[2]) ? 'word' : 'name', v: m[2] });
    else out.push({ t: 'op', v: m[3]! });
  }
  return out;
}

const pathOf = (name: string, names: Names) => name.split('.').map((p) => (p.startsWith('#') ? names?.[p] ?? fail(`no name for ${p}`) : p));
const fail = (m: string): never => { throw new Error(m); };
const read = (item: Row | undefined, path: string[]): unknown => path.reduce<unknown>((x, p) => (x && typeof x === 'object' ? (x as Row)[p] : undefined), item);

/** Text is ordered by its bytes, like the keys; numbers by size. Different kinds never compare. */
function compare(a: unknown, b: unknown): number | undefined {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string') return Buffer.compare(Buffer.from(a), Buffer.from(b));
  return undefined;
}

class Reader {
  private i = 0;
  constructor(private list: Token[], private names: Names, private values: Row | undefined) {}
  peek(v?: string) { const x = this.list[this.i]; return v === undefined ? x : x?.v.toUpperCase() === v ? x : undefined; }
  take(v?: string): Token { const x = this.peek(v); if (!x) throw new Error(`Expression: expected ${v ?? 'more'} but found ${this.peek()?.v ?? 'the end'}`); this.i++; return x; }
  value(v: string) { if (!this.values || !(v in this.values)) throw new Error(`Expression: no value for ${v}`); return this.values[v]; }
  path(name: string) { return pathOf(name, this.names); }

  or(item: Row | undefined): boolean { let r = this.and(item); while (this.peek('OR')) { this.take(); const n = this.and(item); r = r || n; } return r; }
  private and(item: Row | undefined): boolean { let r = this.not(item); while (this.peek('AND')) { this.take(); const n = this.not(item); r = r && n; } return r; }
  private not(item: Row | undefined): boolean { if (this.peek('NOT')) { this.take(); return !this.not(item); } return this.test(item); }
  private test(item: Row | undefined): boolean {
    if (this.peek('(')) { this.take(); const r = this.or(item); this.take(')'); return r; }
    const first = this.peek()!;
    const next = this.list[this.i + 1];
    if (first.t === 'name' && next?.v === '(') {
      this.take(); this.take('(');
      const p = this.path(this.take().v);
      const have = read(item, p);
      let r: boolean;
      if (first.v === 'attribute_exists') r = have !== undefined;
      else if (first.v === 'attribute_not_exists') r = have === undefined;
      else if (first.v === 'begins_with') { this.take(','); const v = this.operand(item); r = typeof have === 'string' && typeof v === 'string' && have.startsWith(v); }
      else throw new Error(`Expression: ${first.v} is not supported`);
      this.take(')');
      return r;
    }
    const a = this.operand(item);
    if (this.peek('BETWEEN')) { this.take(); const lo = this.operand(item); this.take('AND'); const hi = this.operand(item); const x = compare(a, lo); const y = compare(a, hi); return x !== undefined && y !== undefined && x >= 0 && y <= 0; }
    if (this.peek('IN')) {
      this.take(); this.take('(');
      let r = false;
      do { r = this.operand(item) === a || r; } while (this.peek(',') && this.take());
      this.take(')');
      return r && a !== undefined;
    }
    const op = this.take().v;
    const b = this.operand(item);
    if (op === '=') return a !== undefined && a === b;
    if (op === '<>') return a !== b;
    const c = compare(a, b);
    if (c === undefined) return false;
    return op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : op === '>=' ? c >= 0 : fail(`Expression: ${op} is not supported`);
  }
  operand(item: Row | undefined): unknown {
    const x = this.take();
    if (x.t === 'value') return this.value(x.v);
    if (x.v === 'if_not_exists') { this.take('('); const have = read(item, this.path(this.take().v)); this.take(','); const other = this.operand(item); this.take(')'); return have === undefined ? other : have; }
    if (x.t !== 'name') throw new Error(`Expression: unexpected ${x.v}`);
    return read(item, this.path(x.v));
  }
  end() { if (this.peek()) throw new Error(`Expression: unexpected ${this.peek()!.v}`); }
}

export function holds(expr: string | undefined, item: Row | undefined, names: Names, values: Row | undefined): boolean {
  if (!expr) return true;
  const r = new Reader(tokens(expr), names, values);
  const out = r.or(item);
  r.end();
  return out;
}

export function applyUpdate(expr: string, item: Row, names: Names, values: Row | undefined): Row {
  const next = structuredClone(item);
  const r = new Reader(tokens(expr), names, values);
  const put = (path: string[], v: unknown) => {
    let o: Row = next;
    for (const p of path.slice(0, -1)) { const x = o[p]; if (!x || typeof x !== 'object') throw new Error(`Update: ${path.join('.')} has no place`); o = x as Row; }
    if (v === undefined) delete o[path.at(-1)!]; else o[path.at(-1)!] = v;
  };
  const each = (fn: () => void) => { do fn(); while (r.peek(',') && r.take()); };
  while (r.peek()) {
    const w = r.take().v.toUpperCase();
    if (w === 'SET') each(() => {
      const p = r.path(r.take().v);
      r.take('=');
      // Every right-hand side sees the item as it was before.
      let v = r.operand(item);
      if (r.peek('+') || r.peek('-')) { const op = r.take().v; const n = r.operand(item) as number; v = op === '+' ? (v as number) + n : (v as number) - n; }
      if (v === undefined) throw new Error(`Update: no value for ${p.join('.')}`);
      put(p, v);
    });
    else if (w === 'REMOVE') each(() => put(r.path(r.take().v), undefined));
    else if (w === 'ADD') each(() => { const p = r.path(r.take().v); const v = r.operand(item) as number; put(p, ((read(item, p) as number | undefined) ?? 0) + v); });
    else throw new Error(`Update: ${w} is not supported`);
  }
  return next;
}

// ---------------------------------------------------------------- commands

const KEYS = ['PK', 'SK', 'GSI1PK', 'GSI1SK', 'GSI2PK', 'GSI2SK'] as const;
const ident = (name: string) => { if (!/^[a-z0-9][\w-]{0,62}$/i.test(name)) throw new Error('Table name not allowed'); return `"${name}"`; };
const columns = (it: Row) => [...KEYS.map((k) => (typeof it[k] === 'string' ? it[k] : null)), typeof it.ttl === 'number' ? Math.floor(it.ttl) : null];
const COLS = 'pk, sk, gsi1pk, gsi1sk, gsi2pk, gsi2sk, ttl';

interface WriteInput { TableName?: string; ConditionExpression?: string; ExpressionAttributeNames?: Names; ExpressionAttributeValues?: Row; ReturnValues?: string }

/** Answers the repositories' commands. */
export class PostgresDoc {
  constructor(readonly sql: Sql) {}

  async send(cmd: { input: unknown }): Promise<never> {
    return await this.run(cmd) as never;
  }

  private async run(cmd: { input: unknown }): Promise<unknown> {
    const input = cmd.input as WriteInput & Row;
    if (cmd instanceof GetCommand) {
      const cur = await this.row(input.TableName!, input.Key as Row);
      return { ...(cur ? { Item: project(cur.item, input.ProjectionExpression as string | undefined, input.ExpressionAttributeNames) } : {}) };
    }
    if (cmd instanceof PutCommand) return this.write(input, input.Item as Row, () => input.Item as Row);
    if (cmd instanceof UpdateCommand) {
      const key = input.Key as Row;
      return this.write(input, key, (cur) => applyUpdate(input.UpdateExpression as string, cur ?? { ...key }, input.ExpressionAttributeNames, input.ExpressionAttributeValues));
    }
    if (cmd instanceof DeleteCommand) return this.write(input, input.Key as Row, () => null);
    if (cmd instanceof QueryCommand) return this.query(input);
    if (cmd instanceof ScanCommand) return this.query({ ...input, scan: true });
    if (cmd instanceof BatchGetCommand) {
      const out: Record<string, Row[]> = {};
      for (const [table, q] of Object.entries(input.RequestItems as Record<string, { Keys: Row[]; ProjectionExpression?: string; ExpressionAttributeNames?: Names }>)) {
        const r = await this.sql.query(`SELECT t.data FROM ${ident(table)} t JOIN unnest($1::text[], $2::text[]) AS k(pk, sk) ON t.pk = k.pk AND t.sk = k.sk`, [q.Keys.map((k) => k.PK), q.Keys.map((k) => k.SK)]);
        out[table] = r.rows.map((x) => project(fromDb(x.data), q.ProjectionExpression, q.ExpressionAttributeNames));
      }
      return { Responses: out };
    }
    if (cmd instanceof BatchWriteCommand) {
      for (const [table, list] of Object.entries(input.RequestItems as Record<string, { PutRequest?: { Item: Row }; DeleteRequest?: { Key: Row } }[]>)) {
        const gone = list.flatMap((x) => (x.DeleteRequest ? [x.DeleteRequest.Key] : []));
        if (gone.length) await this.sql.query(`DELETE FROM ${ident(table)} t USING unnest($1::text[], $2::text[]) AS k(pk, sk) WHERE t.pk = k.pk AND t.sk = k.sk`, [gone.map((k) => k.PK), gone.map((k) => k.SK)]);
        const put = list.flatMap((x) => (x.PutRequest ? [x.PutRequest.Item] : []));
        if (put.length) {
          const params: unknown[] = [];
          const rows = put.map((it) => `(${[...columns(it), toJson(it)].map((v) => { params.push(v); return `$${params.length}`; }).join(', ')})`);
          await this.sql.query(`INSERT INTO ${ident(table)} (${COLS}, data) VALUES ${rows.join(', ')} ${REPLACE}`, params);
        }
      }
      return { UnprocessedItems: {} };
    }
    throw new Error(`This command is not supported on PostgreSQL: ${cmd.constructor.name}`);
  }

  private async row(table: string, key: Row): Promise<{ item: Row; rev: string } | null> {
    const r = await this.sql.query(`SELECT data, rev::text AS rev FROM ${ident(table)} WHERE pk = $1 AND sk = $2`, [key.PK, key.SK]);
    const x = r.rows[0];
    return x ? { item: fromDb(x.data), rev: x.rev as string } : null;
  }

  /** `next` gives the new item from the current one, or null to delete it. */
  private async write(input: WriteInput, key: Row, next: (cur: Row | undefined) => Row | null): Promise<unknown> {
    const T = ident(input.TableName!);
    const back = (was: Row | undefined, now: Row | null) => {
      const v = input.ReturnValues;
      if (v === 'ALL_OLD') return was ? { Attributes: was } : {};
      return (v === 'ALL_NEW' || v === 'UPDATED_NEW') && now ? { Attributes: now } : {};
    };
    for (let attempt = 0; attempt < 50; attempt++) {
      // The most common write, a new reading or record without a condition, is one statement.
      const blind = !input.ConditionExpression && !input.ReturnValues && attempt === 0 && !('UpdateExpression' in input);
      if (blind) {
        const it = next(undefined);
        if (it) await this.sql.query(`INSERT INTO ${T} (${COLS}, data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ${REPLACE}`, [...columns(it), toJson(it)]);
        else await this.sql.query(`DELETE FROM ${T} WHERE pk = $1 AND sk = $2`, [key.PK, key.SK]);
        return {};
      }
      const cur = await this.row(input.TableName!, key);
      if (!holds(input.ConditionExpression, cur?.item, input.ExpressionAttributeNames, input.ExpressionAttributeValues)) throw new ConditionalCheckFailedException();
      const it = next(cur?.item);
      let changed: number;
      if (!it) {
        if (!cur) return {};
        changed = (await this.sql.query(`DELETE FROM ${T} WHERE pk = $1 AND sk = $2 AND rev = $3`, [key.PK, key.SK, cur.rev])).rowCount;
      } else if (cur) {
        changed = (await this.sql.query(`UPDATE ${T} SET (${COLS}, data, rev) = ($1,$2,$3,$4,$5,$6,$7,$8,DEFAULT) WHERE pk = $1 AND sk = $2 AND rev = $9`, [...columns(it), toJson(it), cur.rev])).rowCount;
      } else {
        changed = (await this.sql.query(`INSERT INTO ${T} (${COLS}, data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (pk, sk) DO NOTHING`, [...columns(it), toJson(it)])).rowCount;
      }
      if (changed) return back(cur?.item, it);
      // Someone else changed this row in between: look again.
      await new Promise((ok) => setTimeout(ok, Math.random() * Math.min(50, 2 ** attempt)));
    }
    throw new Error('The database row is changed by too many writers at once');
  }

  private async query(q: Row & WriteInput & { scan?: boolean }): Promise<unknown> {
    const ix = q.IndexName ? String(q.IndexName).toLowerCase() : '';
    const [pk, sk] = [`${ix}pk`, `${ix}sk`];
    const params: unknown[] = [];
    const $ = (v: unknown) => { params.push(v); return `$${params.length}`; };
    const where: string[] = [];
    if (!q.scan) {
      const list = tokens(q.KeyConditionExpression as string);
      const r = new Reader(list, q.ExpressionAttributeNames, q.ExpressionAttributeValues);
      do {
        const w = r.take().v;
        const col = (name: string) => { const n = r.path(name).join('.').toLowerCase(); return n === pk || n === sk ? n : fail(`Query: ${name} is not a key of this index`); };
        if (w === 'begins_with') {
          r.take('('); const c = col(r.take().v); r.take(','); const v = r.operand(undefined) as string; r.take(')');
          // Everything from the prefix up to the last text that starts with it, so the index is used.
          where.push(`${c} >= ${$(v)}`, `${c} < ${$(`${v}\u{10ffff}`)}`);
        } else {
          const c = col(w);
          const op = r.take().v.toUpperCase();
          const v = $(r.operand(undefined));
          if (op === 'BETWEEN') { r.take('AND'); where.push(`${c} >= ${v}`, `${c} <= ${$(r.operand(undefined))}`); } else if (['=', '<', '<=', '>', '>='].includes(op)) where.push(`${c} ${op} ${v}`); else fail(`Query: ${op} is not supported`);
        }
      } while (r.peek('AND') && r.take());
      r.end();
    }
    const down = q.ScanIndexForward === false;
    const start = q.ExclusiveStartKey as Row | undefined;
    if (start) {
      const cols = ix ? [sk, 'pk', 'sk'] : q.scan ? ['pk', 'sk'] : ['sk'];
      where.push(`(${cols.join(', ')}) ${down ? '<' : '>'} (${cols.map((c) => $(start[c.toUpperCase()])).join(', ')})`);
    }
    const dir = down ? 'DESC' : 'ASC';
    const order = (ix ? [sk, 'pk', 'sk'] : ['pk', 'sk']).map((c) => `${c} ${dir}`).join(', ');
    const limit = q.Limit as number | undefined;
    const tail = `FROM ${ident(q.TableName!)}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`;
    if (q.Select === 'COUNT' && !q.FilterExpression && !limit) return { Count: Number((await this.sql.query(`SELECT count(*)::int AS n ${tail}`, params)).rows[0]!.n) };
    const r = await this.sql.query(`SELECT data ${tail} ORDER BY ${order}${limit ? ` LIMIT ${$(limit)}` : ''}`, params);
    const all = r.rows.map((x) => fromDb(x.data));
    const items = all.filter((it) => holds(q.FilterExpression as string | undefined, it, q.ExpressionAttributeNames, q.ExpressionAttributeValues));
    const last = limit && all.length === limit ? all.at(-1)! : undefined;
    return {
      Count: items.length, ScannedCount: all.length,
      ...(q.Select === 'COUNT' ? {} : { Items: items.map((it) => project(it, q.ProjectionExpression as string | undefined, q.ExpressionAttributeNames)) }),
      ...(last ? { LastEvaluatedKey: Object.fromEntries(['PK', 'SK', ...(ix ? [pk.toUpperCase(), sk.toUpperCase()] : [])].map((k) => [k, last[k]])) } : {}),
    };
  }
}

const REPLACE = `ON CONFLICT (pk, sk) DO UPDATE SET gsi1pk = excluded.gsi1pk, gsi1sk = excluded.gsi1sk, gsi2pk = excluded.gsi2pk, gsi2sk = excluded.gsi2sk, ttl = excluded.ttl, data = excluded.data, rev = excluded.rev`;

function project(it: Row, expr: string | undefined, names: Names): Row {
  if (!expr) return it;
  const out: Row = {};
  for (const raw of expr.split(',')) {
    const path = pathOf(raw.trim(), names);
    const v = read(it, path);
    if (v === undefined) continue;
    let o = out;
    for (const p of path.slice(0, -1)) o = (o[p] ??= {}) as Row;
    o[path.at(-1)!] = v;
  }
  return out;
}

// ---------------------------------------------------------------- tables and upkeep

/**
 * The table definitions, as SQL that may be run again. In the database itself:
 *  - audit records can be added and read, never changed or removed, not even by the console;
 *  - row security is on with no rule for anyone, so Supabase's public web interface sees nothing:
 *    only the server, which signs in as the owner, reaches the data.
 */
export function schemaSql(t: TableNames): string {
  const out: string[] = [];
  for (const [key, def] of Object.entries(TABLE_DEFS) as [keyof TableNames, (typeof TABLE_DEFS)[keyof TableNames]][]) {
    const T = ident(t[key]);
    const idx = (s: string) => ident(`${t[key]}_${s}`);
    out.push(`CREATE SEQUENCE IF NOT EXISTS ${idx('rev')};`,
      `CREATE TABLE IF NOT EXISTS ${T} (pk text COLLATE "C" NOT NULL, sk text COLLATE "C" NOT NULL, gsi1pk text COLLATE "C", gsi1sk text COLLATE "C", gsi2pk text COLLATE "C", gsi2sk text COLLATE "C", ttl bigint, rev bigint NOT NULL DEFAULT nextval('${idx('rev')}'), data jsonb NOT NULL, PRIMARY KEY (pk, sk));`);
    for (const g of def.gsis) out.push(`CREATE INDEX IF NOT EXISTS ${idx(g.toLowerCase())} ON ${T} (${g.toLowerCase()}pk, ${g.toLowerCase()}sk, pk, sk) WHERE ${g.toLowerCase()}pk IS NOT NULL;`);
    if ('ttl' in def) out.push(`CREATE INDEX IF NOT EXISTS ${idx('ttl')} ON ${T} (ttl) WHERE ttl IS NOT NULL;`);
    out.push(`ALTER TABLE ${T} ENABLE ROW LEVEL SECURITY;`);
  }
  const audit = ident(t.audit);
  const fn = ident(`${t.audit}_keep`);
  out.push(
    `CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Audit records cannot be changed or removed'; END $$;`,
    `DROP TRIGGER IF EXISTS keep_rows ON ${audit};`, `CREATE TRIGGER keep_rows BEFORE UPDATE OR DELETE ON ${audit} FOR EACH ROW EXECUTE FUNCTION ${fn}();`,
    `DROP TRIGGER IF EXISTS keep_table ON ${audit};`, `CREATE TRIGGER keep_table BEFORE TRUNCATE ON ${audit} FOR EACH STATEMENT EXECUTE FUNCTION ${fn}();`,
  );
  return out.join('\n');
}
export async function ensurePostgres(sql: Sql, t: TableNames): Promise<void> {
  // One message, so one transaction: all of it or nothing. Copies starting together wait for each other.
  await sql.query(`SELECT pg_advisory_xact_lock(7205759403);\n${schemaSql(t)}`);
}

/** Removes records past their end time (detailed readings, sessions). PostgreSQL has no timer of its own for this. */
export async function removeExpired(sql: Sql, t: TableNames, now: Date, batch = 5000): Promise<number> {
  let n = 0;
  for (const key of ['telemetry', 'ephemeral'] as const) {
    for (;;) {
      const r = await sql.query(`DELETE FROM ${ident(t[key])} WHERE (pk, sk) IN (SELECT pk, sk FROM ${ident(t[key])} WHERE ttl < $1 LIMIT ${batch})`, [Math.floor(now.getTime() / 1000)]);
      n += r.rowCount;
      if (r.rowCount < batch) break;
    }
  }
  return n;
}
