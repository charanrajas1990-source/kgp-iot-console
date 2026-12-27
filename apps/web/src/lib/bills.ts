import { useCallback, useEffect, useState } from 'react';
import type { BillingLine, BillingPreview, BillingTotals, GenerationLine, InvoiceDto, TariffDto } from '@kgp/shared';
import { api, ApiError } from './api.ts';
import { t } from './strings.ts';

/** One location's month. Once an invoice exists its own lines count: an issued one never changes, whatever arrives later. */
export interface Bill { siteId: string; siteName: string; monthComplete: boolean; invoice: InvoiceDto | null; tariff: TariffDto; lines: BillingLine[]; generation: GenerationLine[]; totals: BillingTotals; needsReview: number }

async function load(siteId: string, month: string): Promise<Bill> {
  const p = await api<BillingPreview>('GET', `/billing/preview?month=${month}&site=${encodeURIComponent(siteId)}`);
  const invoice = p.invoice ? await api<InvoiceDto>('GET', `/invoices/${encodeURIComponent(p.invoice.id)}`) : null;
  const from = invoice ?? p;
  return { siteId, siteName: p.siteName, monthComplete: p.monthComplete, invoice, tariff: from.tariff, lines: from.lines, generation: from.generation, totals: from.totals, needsReview: from.needsReview };
}

export function useBills(siteIds: string[], month: string) {
  const key = `${month}|${siteIds.join()}`;
  const [state, setState] = useState<{ key: string; bills: Bill[] } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((x) => x + 1), []);
  useEffect(() => {
    if (!siteIds.length) return;
    let alive = true;
    Promise.all(siteIds.map((s) => load(s, month)))
      .then((bills) => { if (alive) { setState({ key, bills }); setError(null); } })
      .catch((e: unknown) => { if (alive) setError(e instanceof ApiError ? e : new ApiError(0, 'ERROR', t('loadFailed'))); });
    return () => { alive = false; };
  }, [key, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return { bills: state?.key === key ? state.bills : null, error, reload };
}
