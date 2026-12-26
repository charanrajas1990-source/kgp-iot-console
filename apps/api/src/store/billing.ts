import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { InvoiceDto, TariffDto } from '@kgp/shared';
import { isConditionFailed, type Db } from './db.ts';

const strip = <T>(item: Record<string, unknown>): T => {
  const { PK: _a, SK: _b, GSI1PK: _c, GSI1SK: _d, GSI2PK: _e, GSI2SK: _f, ...rest } = item;
  return rest as T;
};

export class StaleError extends Error {}

/** Tariff versions. Never updated or deleted: a change is a new version with its own start date. */
export class TariffRepo {
  constructor(private db: Db) {}

  async list(): Promise<TariffDto[]> {
    const r = await this.db.doc.send(new QueryCommand({
      TableName: this.db.t.main, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': 'TARIFF' },
    }));
    return (r.Items ?? []).map((i) => strip<TariffDto>(i)).sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : a.effectiveFrom > b.effectiveFrom ? 1 : a.createdAt < b.createdAt ? -1 : 1));
  }

  /** Fails if a version already starts on that date (one version per start date). */
  async add(t: TariffDto): Promise<boolean> {
    try {
      await this.db.doc.send(new PutCommand({
        TableName: this.db.t.main, Item: { PK: 'TARIFF', SK: t.effectiveFrom, ...t }, ConditionExpression: 'attribute_not_exists(PK)',
      }));
      return true;
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
  }
}

/**
 * Invoices. One item per invoice (lines included). A lock item makes sure a site has at most one
 * draft or issued invoice per month. Issued and void invoices are never changed: every write after
 * creation is conditional on the status it expects.
 *
 * Only single-item conditional writes are used (the local database has no transactions). Where two
 * writes are needed, the second one's failure leaves a state the next call repairs: a lock pointing
 * at a missing or void invoice is taken over, and an abandoned invoice number is given to the next
 * invoice, so numbers stay without gaps.
 */
export class InvoiceRepo {
  constructor(private db: Db) {}

  private lockKey = (siteId: string, month: string) => ({ PK: `INVLOCK#${siteId}`, SK: month });

  async get(id: string): Promise<InvoiceDto | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: `INV#${id}`, SK: 'META' }, ConsistentRead: true }));
    return r.Item ? strip<InvoiceDto>(r.Item) : null;
  }

  async forMonth(month: string): Promise<InvoiceDto[]> {
    const out: InvoiceDto[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.main, IndexName: 'GSI1', KeyConditionExpression: 'GSI1PK = :p AND begins_with(GSI1SK, :m)',
        ExpressionAttributeValues: { ':p': 'INVOICES', ':m': `${month}#` }, ExclusiveStartKey,
      }));
      (r.Items ?? []).forEach((i) => out.push(strip<InvoiceDto>(i)));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out;
  }

  private item(inv: InvoiceDto) {
    return { PK: `INV#${inv.id}`, SK: 'META', GSI1PK: 'INVOICES', GSI1SK: `${inv.month}#${inv.siteId}#${inv.createdAt}`, ...inv };
  }

  /** Creates a draft. Returns the id of the site's current invoice for the month instead, if there is one. */
  async createDraft(inv: InvoiceDto): Promise<{ ok: true } | { ok: false; existingId: string }> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.db.doc.send(new PutCommand({
          TableName: this.db.t.main, Item: { ...this.lockKey(inv.siteId, inv.month), invoiceId: inv.id }, ConditionExpression: 'attribute_not_exists(PK)',
        }));
        await this.db.doc.send(new PutCommand({ TableName: this.db.t.main, Item: this.item(inv), ConditionExpression: 'attribute_not_exists(PK)' }));
        return { ok: true };
      } catch (err) {
        if (!isConditionFailed(err)) throw err;
      }
      const lock = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: this.lockKey(inv.siteId, inv.month), ConsistentRead: true }));
      const heldBy = lock.Item?.invoiceId as string | undefined;
      if (!heldBy) continue;
      const holder = await this.get(heldBy);
      if (holder && holder.status !== 'void') return { ok: false, existingId: heldBy };
      // The lock was left behind by a void or never-written invoice: free it and try again.
      await this.db.doc.send(new DeleteCommand({
        TableName: this.db.t.main, Key: this.lockKey(inv.siteId, inv.month), ConditionExpression: 'invoiceId = :i', ExpressionAttributeValues: { ':i': heldBy },
      })).catch((err) => { if (!isConditionFailed(err)) throw err; });
    }
    throw new StaleError('busy');
  }

  /** Replaces a draft's content (recalculation, decisions). Fails if it is no longer the same draft. */
  async saveDraft(inv: InvoiceDto, expectedComputedAt: string): Promise<void> {
    try {
      await this.db.doc.send(new PutCommand({
        TableName: this.db.t.main, Item: this.item(inv),
        ConditionExpression: '#s = :d AND computedAt = :c', ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':d': 'draft', ':c': expectedComputedAt },
      }));
    } catch (err) {
      if (isConditionFailed(err)) throw new StaleError('changed');
      throw err;
    }
  }

  /** Deletes a draft and frees the month for a new one. */
  async deleteDraft(inv: InvoiceDto): Promise<void> {
    try {
      await this.db.doc.send(new DeleteCommand({
        TableName: this.db.t.main, Key: { PK: `INV#${inv.id}`, SK: 'META' }, ConditionExpression: '#s = :d AND computedAt = :c',
        ExpressionAttributeNames: { '#s': 'status' }, ExpressionAttributeValues: { ':d': 'draft', ':c': inv.computedAt },
      }));
    } catch (err) {
      if (isConditionFailed(err)) throw new StaleError('changed');
      throw err;
    }
    await this.releaseLock(inv);
  }

  private async releaseLock(inv: InvoiceDto) {
    await this.db.doc.send(new DeleteCommand({
      TableName: this.db.t.main, Key: this.lockKey(inv.siteId, inv.month), ConditionExpression: 'invoiceId = :i', ExpressionAttributeValues: { ':i': inv.id },
    })).catch((err) => { if (!isConditionFailed(err)) throw err; });
  }

  /**
   * Issues a draft with the next number of the financial year. A number is first claimed with a
   * conditional write (so two invoices never share one), then written to the invoice. If the
   * invoice changed in between, the claim is marked abandoned and the next invoice reuses it.
   */
  async issue(inv: InvoiceDto, fy: string, format: (seq: number) => string, issuedAt: string, byName: string): Promise<InvoiceDto> {
    const pk = `INVNO#FY${fy}`;
    for (let attempt = 0; attempt < 8; attempt++) {
      const lastQ = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.main, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': pk },
        ScanIndexForward: false, Limit: 1, ConsistentRead: true,
      }));
      const last = lastQ.Items?.[0] as { SK: string; seq: number; abandoned?: boolean } | undefined;
      const reuse = !!last?.abandoned;
      const seq = reuse ? last!.seq : (last?.seq ?? 0) + 1;
      try {
        await this.db.doc.send(new PutCommand({
          TableName: this.db.t.main, Item: { PK: pk, SK: String(seq).padStart(8, '0'), seq, invoiceId: inv.id, at: issuedAt },
          ...(reuse
            ? { ConditionExpression: 'abandoned = :t', ExpressionAttributeValues: { ':t': true } }
            : { ConditionExpression: 'attribute_not_exists(PK)' }),
        }));
      } catch (err) {
        if (isConditionFailed(err)) continue; // someone else took it; look again
        throw err;
      }
      const next: InvoiceDto = { ...inv, status: 'issued', number: format(seq), issuedAt, issuedByName: byName };
      try {
        await this.db.doc.send(new PutCommand({
          TableName: this.db.t.main, Item: this.item(next),
          ConditionExpression: '#s = :d AND computedAt = :c', ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: { ':d': 'draft', ':c': inv.computedAt },
        }));
        return next;
      } catch (err) {
        await this.db.doc.send(new UpdateCommand({
          TableName: this.db.t.main, Key: { PK: pk, SK: String(seq).padStart(8, '0') }, UpdateExpression: 'SET abandoned = :t',
          ConditionExpression: 'invoiceId = :i', ExpressionAttributeValues: { ':t': true, ':i': inv.id },
        })).catch(() => undefined);
        if (isConditionFailed(err)) throw new StaleError('changed');
        throw err;
      }
    }
    throw new StaleError('busy');
  }

  /** Voids an issued invoice. Its number stays used; the month is freed for a new invoice. */
  async void(inv: InvoiceDto, at: string, byName: string, reason: string): Promise<InvoiceDto> {
    const next: InvoiceDto = { ...inv, status: 'void', voidedAt: at, voidedByName: byName, voidReason: reason };
    try {
      await this.db.doc.send(new PutCommand({
        TableName: this.db.t.main, Item: this.item(next),
        ConditionExpression: '#s = :i', ExpressionAttributeNames: { '#s': 'status' }, ExpressionAttributeValues: { ':i': 'issued' },
      }));
    } catch (err) {
      if (isConditionFailed(err)) throw new StaleError('changed');
      throw err;
    }
    await this.releaseLock(inv);
    return next;
  }
}
