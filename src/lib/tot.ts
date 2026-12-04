import type { SupabaseClient } from "@supabase/supabase-js";
import { computeTotals } from "@/lib/billing";
import { billingType, jobItemParts, rulesOf, TOT_RATE_PCT, type ClientType, type Ticket } from "@/lib/types";

type Row = Ticket & {
  clients: { client_type: ClientType; internal: boolean };
  time_entries: { started_at: string; ended_at: string | null }[];
  ticket_parts: { qty: number; unit_price_cents: number }[];
  expense_items: { amount_cents: number; markup_pct: number }[];
};

export type Tot = { jobsCents: number; feesCents: number; totCents: number };

/** One payment the app knows about: a paid job or a contract fee marked paid. */
export type ReceivedItem = { label: string; paidOn: string; cents: number; source: "job" | "contract" };

/**
 * Every payment received between two dates: paid jobs (labor, parts and items, including parts charged on service
 * calls) by the day they were paid, plus contract fees by the day they were paid. Swiftnet IT's own jobs bring in no money.
 */
export async function receivedBetween(supabase: SupabaseClient, from: string, to: string): Promise<ReceivedItem[]> {
  const [{ data: jobs, error }, { data: fees, error: feesError }] = await Promise.all([
    supabase
      .from("tickets")
      .select("*, clients!inner(client_type, internal, name), time_entries(started_at, ended_at), ticket_parts(qty, unit_price_cents), expense_items(amount_cents, markup_pct)")
      .eq("status", "paid")
      .gte("paid_on", from)
      .lte("paid_on", to),
    supabase.from("contract_payments").select("amount_cents, paid_on, month, clients(name)").gte("paid_on", from).lte("paid_on", to),
  ]);
  if (error || feesError) throw new Error((error ?? feesError)!.message);
  const jobItems = ((jobs ?? []) as unknown as (Row & { clients: { name: string } })[])
    // Service calls charge no time, so a paid call adds only the parts and items charged on it.
    .filter((t) => !t.clients.internal)
    .map((t): ReceivedItem => {
      const entries = t.time_entries.map((e) => ({ startedAt: e.started_at, endedAt: e.ended_at }));
      const parts = [...t.ticket_parts.map((p) => ({ qty: Number(p.qty), unitPriceCents: p.unit_price_cents })), ...jobItemParts(t.expense_items)];
      const cents = computeTotals(entries, parts, rulesOf(t, billingType(t.clients.client_type, t.is_project))).totalCents;
      return { label: `Job #${t.number} · ${t.clients.name}`, paidOn: t.paid_on ?? from, cents, source: "job" };
    });
  const feeItems = ((fees ?? []) as unknown as { amount_cents: number; paid_on: string; month: string; clients: { name: string } | null }[]).map(
    (p): ReceivedItem => ({ label: `${p.clients?.name ?? "Contract"} · fee for ${p.month}`, paidOn: p.paid_on, cents: p.amount_cents, source: "contract" }),
  );
  return [...jobItems, ...feeItems].filter((i) => i.cents > 0).sort((a, b) => a.paidOn.localeCompare(b.paidOn));
}

/** TOT on all the money received between two dates (see `receivedBetween`). */
export async function totFor(supabase: SupabaseClient, from: string, to: string): Promise<Tot> {
  const items = await receivedBetween(supabase, from, to);
  const jobsCents = items.filter((i) => i.source === "job").reduce((s, i) => s + i.cents, 0);
  const feesCents = items.filter((i) => i.source === "contract").reduce((s, i) => s + i.cents, 0);
  return { jobsCents, feesCents, totCents: Math.round(((jobsCents + feesCents) * TOT_RATE_PCT) / 100) };
}

/** The expense a month's approved TOT is recorded as, dated the last day of that month. */
export const TOT_VENDOR = "TOT";
export const TOT_CATEGORY = "Taxes";
