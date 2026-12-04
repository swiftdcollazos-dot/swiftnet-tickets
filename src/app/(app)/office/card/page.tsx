import { redirect } from "next/navigation";
import { Suspense } from "react";
import { requireUser } from "@/lib/supabase/server";
import { permissions } from "@/lib/owner";
import { formatMoney } from "@/lib/billing";
import { formatDate } from "@/lib/time";
import { deleteCardStatement } from "@/app/actions";
import { ConfirmButton } from "@/components/confirm-button";
import { Loading } from "@/components/loading";
import { AddStatementButton, CategorySelect, JumpToMonth, StatementForm } from "@/components/card-forms";
import { WarningBadges } from "@/components/warning-badges";
import { yearColor, yearsOf } from "@/lib/year-colors";
import { PAYMENT_CATEGORY, byCategory, estimateMiles, statementWarnings, learnFrom, type Learned, monthLabel, type CardLine, type CardStatement } from "@/lib/card";

// Reading an uploaded statement can take a while.
export const maxDuration = 120;

export default function CardUsagePage() {
  return (
    <>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="h1 mb-1">Credit card usage</h1>
          <p className="text-sm text-slate-500">Kept separate from Expenses: nothing here is added to expense totals.</p>
        </div>
        <AddStatementButton />
      </div>
      <Suspense fallback={<Loading />}>
        <CardUsage />
      </Suspense>
    </>
  );
}

const BAR: Record<string, string> = {
  "Parts and equipment": "bg-amber-500",
  "Software and subscriptions": "bg-violet-500",
  Travel: "bg-sky-500",
  Fuel: "bg-red-500",
  Shipping: "bg-teal-500",
  "Company lunch": "bg-orange-500",
  "Company dinner": "bg-rose-600",
  Entertainment: "bg-pink-500",
  "Customer incentives": "bg-cyan-600",
  "Customer cybersecurity subscriptions": "bg-blue-800",
  "Research and development": "bg-lime-600",
  "Government taxes": "bg-stone-600",
  "Health insurance": "bg-emerald-600",
  "Car insurance": "bg-indigo-400",
  "Automobile parts": "bg-zinc-500",
  "Insurance": "bg-teal-700",
  "To review": "bg-red-500",
  "Local purchases": "bg-green-600",
  Other: "bg-slate-400",
};

function LineRow({ l }: { l: CardLine }) {
  return (
    <li className="flex items-start justify-between gap-3 py-1.5 text-sm">
      <span className="min-w-0">
        <span className="block truncate">{l.merchant}</span>
        <span className="flex flex-wrap items-center gap-1 text-xs text-slate-500">
          {formatDate(l.posted_on)}
          {l.notes ? ` · ${l.notes}` : ""}
          <CategorySelect id={l.id} category={l.category} />
        </span>
      </span>
      <span className={`shrink-0 font-semibold tabular-nums ${l.amount_cents < 0 ? "text-green-700" : ""}`}>{formatMoney(l.amount_cents)}</span>
    </li>
  );
}

function Statement({ s, lines, learned, otherMonths }: { s: CardStatement; lines: CardLine[]; learned: Learned; otherMonths: number[] }) {
  const categories = byCategory(lines);
  const payments = lines.filter((l) => l.category === PAYMENT_CATEGORY);
  const warnings = statementWarnings(s, lines, otherMonths);
  const spent = categories.reduce((sum, c) => sum + c.cents, 0);
  const top = categories[0]?.cents || 1;
  const usedPct = s.credit_limit_cents ? Math.min(100, Math.round((s.new_balance_cents / s.credit_limit_cents) * 100)) : 0;

  return (
    // Same color as this year's rows in the month-by-month table.
    <details id={`month-${s.id}`} className={`card group scroll-mt-4 border-l-4 ${yearColor(s.statement_month.slice(0, 4)).edge} ${yearColor(s.statement_month.slice(0, 4)).row}`}>
      <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
       <span className="flex items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="block font-semibold">{monthLabel(s.statement_month)}</span>
          <span className="block truncate text-sm text-slate-500">
            {s.card_name || "Card"} · statement {formatDate(s.statement_date)}
          </span>
        </span>
        <span className="shrink-0 text-right">
          <span className="block text-lg font-bold">{formatMoney(s.charges_cents)}</span>
          <span className="block text-xs text-slate-500">charged</span>
        </span>
       </span>
        {/* What to review, shown even while the month is collapsed: a short badge each, details on hover. */}
        <WarningBadges warnings={warnings} />
        <span className="mt-2 block text-xs text-slate-500 group-open:hidden">Tap to see the charges ▼</span>
      </summary>

      <div className="mt-3 space-y-4 border-t border-slate-100 pt-3">
        <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          <Stat label="Previous balance" value={formatMoney(s.previous_balance_cents)} />
          <Stat label="Payments and credits" value={formatMoney(s.credits_cents)} tone="text-green-700" />
          <Stat label="New balance" value={formatMoney(s.new_balance_cents)} />
          <Stat label={s.due_date ? `Minimum due ${formatDate(s.due_date)}` : "Minimum due"} value={formatMoney(s.minimum_due_cents)} tone="text-red-700" />
        </div>
        <div className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
          <p>
            ✈️ <span className="font-semibold">About {estimateMiles(s.charges_cents).toLocaleString("en-US")} AAdvantage miles</span> from this month&apos;s{" "}
            {formatMoney(s.charges_cents)} in charges (1 mile per $1). The bank confirms them on next month&apos;s statement.
          </p>
          <p className="mt-1 text-sky-800">
            {s.miles_earned != null
              ? `Printed on this statement: ${s.miles_earned.toLocaleString("en-US")} miles, earned on the statement before.`
              : "Miles printed on this statement: not recorded. Add them with ✏️ Edit this statement."}
          </p>
        </div>
        {s.credit_limit_cents > 0 && (
          <div>
            <div className="h-2 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-indigo-500" style={{ width: `${usedPct}%` }} />
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {usedPct}% of the {formatMoney(s.credit_limit_cents)} limit used · {formatMoney(Math.max(0, s.credit_limit_cents - s.new_balance_cents))} available
            </p>
          </div>
        )}


        <section>
          <h3 className="mb-2 font-semibold">Where it went</h3>
          <ul className="space-y-2">
            {categories.map((c) => (
              <li key={c.category}>
                <details>
                  <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                    <span className="flex items-baseline justify-between gap-2 text-sm">
                      <span>
                        {c.category} <span className="text-slate-500">· {c.count} {c.count === 1 ? "charge" : "charges"}</span>
                      </span>
                      <span className="font-semibold tabular-nums">
                        {formatMoney(c.cents)} <span className="font-normal text-slate-500">({spent ? Math.round((c.cents / spent) * 100) : 0}%)</span>
                      </span>
                    </span>
                    <span className="mt-1 block h-2 overflow-hidden rounded-full bg-slate-100">
                      <span className={`block h-full rounded-full ${BAR[c.category] ?? BAR.Other}`} style={{ width: `${Math.max(2, Math.round((c.cents / top) * 100))}%` }} />
                    </span>
                  </summary>
                  <ul className="mt-1 divide-y divide-slate-100 pl-2">
                    {c.lines.map((l) => <LineRow key={l.id} l={l} />)}
                  </ul>
                </details>
              </li>
            ))}
          </ul>
          {lines.length > 0 && spent !== s.charges_cents && (
            <p className="mt-2 text-xs text-red-700">The lines add up to {formatMoney(spent)}, but the statement says {formatMoney(s.charges_cents)} in charges.</p>
          )}
          <p className="mt-2 text-xs text-slate-500">Tap a category to see its charges. Change a charge&apos;s category with its dropdown.</p>
        </section>

        {payments.length > 0 && (
          <section>
            <h3 className="mb-1 font-semibold">Payments and credits</h3>
            <ul className="divide-y divide-slate-100">
              {payments.map((l) => <LineRow key={l.id} l={l} />)}
            </ul>
          </section>
        )}

        <details className="rounded-lg border border-slate-200 p-3">
          <summary className="cursor-pointer font-semibold">✏️ Edit or delete this statement</summary>
          <p className="mt-1 text-xs text-slate-500">Change the totals, any line or its category, add or remove lines, or upload the PDF again to re-read it.</p>
          <div className="mt-3">
            <StatementForm cardName={s.card_name} edit={{ statement: s, lines }} learned={learned} />
          </div>
          <div className="mt-4 border-t border-slate-100 pt-3">
            <ConfirmButton action={deleteCardStatement.bind(null, s.id)} question={`Delete the ${monthLabel(s.statement_month)} statement?`} className="btn-danger w-full">
              Delete this statement
            </ConfirmButton>
          </div>
        </details>
      </div>
    </details>
  );
}

function Stat({ label, value, tone = "" }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-lg bg-slate-50 p-2">
      <p className="text-xs text-slate-500">{label}</p>
      <p className={`font-bold tabular-nums ${tone}`}>{value}</p>
    </div>
  );
}

async function CardUsage() {
  const { supabase, user } = await requireUser();
  if (!permissions(user).office) redirect("/dashboard");
  const [{ data: st, error }, { data: tx, error: txError }] = await Promise.all([
    supabase.from("card_statements").select("*").order("statement_month") /* January at the top, down to December */,
    supabase.from("card_transactions").select("*").order("posted_on").order("merchant"),
  ]);
  if (error || txError) {
    return (
      <p className="card text-sm text-red-700">
        Credit card usage isn&apos;t set up yet. Run setup/credit-card-usage.sql in Supabase first. ({(error ?? txError)?.message})
      </p>
    );
  }
  const statements = (st ?? []) as CardStatement[];
  const lines = (tx ?? []) as CardLine[];
  const learned = learnFrom(lines);
  const linesFor = (id: string) => lines.filter((l) => l.statement_id === id);

  return (
    <div className="space-y-6">
      <details id="add-month" className="card group scroll-mt-4 [&:not([open])]:hidden" open={statements.length === 0}>
        <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between [&::-webkit-details-marker]:hidden">
          <h2 className="h2 mb-0">Add a statement</h2>
          <span className="text-sm text-slate-500" aria-label="Close">✕</span>
        </summary>
        <div className="mt-3">
          <StatementForm cardName={statements.at(-1)?.card_name ?? ""} learned={learned} saved={statements} />
        </div>
      </details>
      {statements.length > 1 && (
        <section className="card overflow-x-auto">
          <h2 className="h2 mb-2">Month by month</h2>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-500">
                <th className="py-1 font-normal">Month</th>
                <th className="py-1 text-right font-normal">Charged</th>
                <th className="py-1 text-right font-normal">Paid</th>
                <th className="py-1 text-right font-normal">Balance</th>
                <th className="py-1 text-right font-normal">Miles</th>
              </tr>
            </thead>
            {yearsOf(statements).map(([year, months]) => {
              const c = yearColor(year);
              return (
                <tbody key={year} className={c.row}>
                  <tr className={c.head}>
                    <td className={`border-l-4 ${c.edge} py-1.5 pl-2 font-semibold`}>{year}</td>
                    <td className="py-1.5 text-right font-semibold tabular-nums">{formatMoney(months.reduce((t, m) => t + m.charges_cents, 0))}</td>
                    <td className="py-1.5 text-right font-semibold tabular-nums text-green-700">{formatMoney(months.reduce((t, m) => t + m.credits_cents, 0))}</td>
                    <td className="py-1.5 text-right text-xs text-slate-500">{months.length} {months.length === 1 ? "month" : "months"}</td>
                    <td className="py-1.5 pr-1 text-right font-semibold tabular-nums">{months.reduce((t, m) => t + (m.miles_earned ?? 0), 0).toLocaleString("en-US")}</td>
                  </tr>
                  {months.map((s) => (
                    <tr key={s.id} className="border-t border-white/70">
                      <td className={`border-l-4 ${c.edge} py-1.5 pl-2`}><JumpToMonth target={`month-${s.id}`}>{monthLabel(s.statement_month)}</JumpToMonth></td>
                      <td className="py-1.5 text-right tabular-nums">{formatMoney(s.charges_cents)}</td>
                      <td className="py-1.5 text-right tabular-nums text-green-700">{formatMoney(s.credits_cents)}</td>
                      <td className="py-1.5 text-right tabular-nums">{formatMoney(s.new_balance_cents)}</td>
                      <td className="py-1.5 pr-1 text-right tabular-nums">{s.miles_earned != null ? s.miles_earned.toLocaleString("en-US") : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              );
            })}
          </table>
        </section>
      )}

      {statements.length === 0 && <p className="card text-center text-slate-500">No statements yet. Add one below.</p>}
      <div className="space-y-3">
        {statements.map((s) => (
          <Statement key={s.id} s={s} lines={linesFor(s.id)} learned={learned} otherMonths={statements.filter((o) => o.id !== s.id).map((o) => o.charges_cents)} />
        ))}
      </div>

    </div>
  );
}
