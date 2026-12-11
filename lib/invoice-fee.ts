import type { createAdminClient } from '@/lib/supabase';

/**
 * The monthly invoice fee for invoices a provider generates in Rex, on any job (referred or their
 * own), added up per month and billed as one fee. Rules (Shiloh 12/10, replacing $0.35 on every
 * invoice): a Pro account (and so the techs its owner adds) pays none; a Free account's first
 * INVOICE_FEE_FREE_PER_MONTH invoices each month are free, then INVOICE_FEE_CENTS each; an invoice
 * the customer paid by card through Rex (a payment gateway) is never counted. Same rule as the Rex
 * backend's invoice_fee_due, which shows the provider their running total.
 *
 * Called by the monthly invoice run for the month that just ended. Writes ONE billing event per
 * account ('invoice_fee', amount = count x fee), keyed `invoice_fee:<account>:<YYYY-MM>` so a
 * re-run never bills a month twice. The event is dated the last moment of that month, so the run
 * then marks it invoiced with the other fees and the auto-charge run on the 5th collects it.
 * Only invoices created in Rex count; an invoice GlasWeld staff make on the Network job page is
 * not the provider's.
 */

type AdminClient = ReturnType<typeof createAdminClient>;

export const INVOICE_FEE_CENTS = Number(process.env.INVOICE_FEE_CENTS || 50);
export const INVOICE_FEE_FREE_PER_MONTH = Number(process.env.INVOICE_FEE_FREE_PER_MONTH ?? 5);

/** How many of a month's invoices carry the fee: none on Pro, on Free those past the free ones. */
export function billableInvoices(count: number, pro: boolean): number {
  if (pro) return 0;
  return Math.max(count - Math.max(INVOICE_FEE_FREE_PER_MONTH, 0), 0);
}

export function monthKey(periodStart: string) {
  return periodStart.slice(0, 7); // YYYY-MM
}

export function monthLabel(periodStart: string) {
  return new Date(periodStart).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Rex invoices per account created in [periodStart, periodEnd). */
export async function countRexInvoices(
  admin: AdminClient,
  periodStart: string,
  periodEnd: string,
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await admin
      .from('invoices')
      .select('account_id')
      .eq('created_from', 'rex')
      // Paid by card through Rex: never charged.
      .is('gateway_provider', null)
      .gte('created_at', periodStart)
      .lt('created_at', periodEnd)
      .order('created_at')
      .range(from, from + page - 1);
    if (error) throw new Error(error.message);
    for (const row of data || []) {
      if (row.account_id) counts.set(row.account_id, (counts.get(row.account_id) || 0) + 1);
    }
    if (!data || data.length < page) break;
  }
  return counts;
}

export async function recordMonthlyInvoiceFees(
  admin: AdminClient,
  periodStart: string,
  periodEnd: string,
): Promise<{ accounts: number; invoices: number; cents: number }> {
  const counts = await countRexInvoices(admin, periodStart, periodEnd);
  if (!counts.size || INVOICE_FEE_CENTS <= 0) return { accounts: 0, invoices: 0, cents: 0 };
  // The plan each account is on when the month is billed.
  const pro = new Set<string>();
  const ids = [...counts.keys()];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await admin
      .from('accounts')
      .select('id, subscription_tier')
      .in('id', ids.slice(i, i + 200));
    if (error) throw new Error(error.message);
    for (const a of data || []) if (String(a.subscription_tier || '').toLowerCase() === 'pro') pro.add(a.id);
  }
  const month = monthKey(periodStart);
  const label = monthLabel(periodStart);
  const occurredAt = new Date(new Date(periodEnd).getTime() - 1000).toISOString();
  const each = `$${(INVOICE_FEE_CENTS / 100).toFixed(2)}`;
  const rows = [...counts]
    .map(([accountId, n]) => ({ accountId, n, billable: billableInvoices(n, pro.has(accountId)) }))
    .filter((r) => r.billable > 0)
    .map(({ accountId, n, billable }) => ({
      billing_key: `invoice_fee:${accountId}:${month}`,
      account_id: accountId,
      event_type: 'invoice_fee',
      description: `Rex invoices, ${label}: ${billable} x ${each} (${n} invoices, first ${INVOICE_FEE_FREE_PER_MONTH} free)`,
      amount_cents: billable * INVOICE_FEE_CENTS,
      status: 'pending',
      occurred_at: occurredAt,
      metadata: { month, invoices: n, billable, free_per_month: INVOICE_FEE_FREE_PER_MONTH, fee_cents: INVOICE_FEE_CENTS },
    }));
  if (!rows.length) return { accounts: 0, invoices: 0, cents: 0 };
  // ignoreDuplicates: a month already billed keeps its fee (a re-run never charges twice).
  const { error } = await admin
    .from('billing_events')
    .upsert(rows, { onConflict: 'billing_key', ignoreDuplicates: true });
  if (error) throw new Error(error.message);
  const invoices = rows.reduce((a, r) => a + r.metadata.billable, 0);
  return { accounts: rows.length, invoices, cents: invoices * INVOICE_FEE_CENTS };
}
