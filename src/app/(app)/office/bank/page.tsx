import { redirect } from "next/navigation";
import { Suspense } from "react";
import { requireUser } from "@/lib/supabase/server";
import { isOwner } from "@/lib/owner";
import { formatMoney } from "@/lib/billing";
import { formatDate } from "@/lib/time";
import { TOT_RATE_PCT } from "@/lib/types";
import { receivedBetween, type ReceivedItem } from "@/lib/tot";
import { deleteBankStatement } from "@/app/bank-actions";
import { ConfirmButton } from "@/components/confirm-button";
import { Loading } from "@/components/loading";
import { AddStatementButton, JumpToMonth } from "@/components/card-forms";
import { BankStatementForm, KindSelect } from "@/components/bank-forms";
import { WarningBadges } from "@/components/warning-badges";
import { yearColor, yearsOf } from "@/lib/year-colors";
import { TOT_KIND, bankWarnings, crossCheck, learnKinds, monthLabel, summarize, totOn, type BankLine, type BankStatement, type BankWarning, type CrossCheck, type LearnedKinds } from "@/lib/bank";

// Reading an uploaded statement can take a while.
export const maxDuration = 120;

export default function BankPage() {
  return (
    <>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="h1 mb-1">Bank statements</h1>
          <p className="text-sm text-slate-500">
            The business account, month by month. TOT is {TOT_RATE_PCT}% of the money that came in from customers, checked against the payments marked in the app.
          </p>
        </div>
        <AddStatementButton />
      </div>
      <Suspense fallback={<Loading />}>
        <Bank />
      </Suspense>
    </>
  );
}

const lastDay = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** Within a dollar counts as equal: banks and the app can round differently. */
const differs = (a: number, b: number) => Math.abs(a - b) > 100;

async function Bank() {
  const { supabase, user } = await requireUser();
  if (!isOwner(user.email)) redirect("/office");
  const [{ data: st, error }, { data: tx, error: txError }] = await Promise.all([
    supabase.from("bank_statements").select("*").order("statement_month"),
    supabase.from("bank_transactions").select("*").order("posted_on").order("description"),
  ]);
  if (error || txError) {
    return (
      <p className="card text-sm text-red-700">
        Bank statements aren&apos;t set up yet. Run setup/bank-statements.sql in Supabase first. ({(error ?? txError)?.message})
      </p>
    );
  }
  const statements = ((st ?? []) as BankStatement[]).map((s) => ({ ...s, opening_balance_cents: Number(s.opening_balance_cents), money_in_cents: Number(s.money_in_cents), money_out_cents: Number(s.money_out_cents), closing_balance_cents: Number(s.closing_balance_cents) }));
  const lines = ((tx ?? []) as BankLine[]).map((l) => ({ ...l, amount_cents: Number(l.amount_cents) }));
  const learned = learnKinds(lines);
  const linesFor = (id: string) => lines.filter((l) => l.statement_id === id);
  // What the app says was received each month, to cross-check the bank.
  const app = new Map<string, ReceivedItem[] | null>(
    await Promise.all(
      [...new Set(statements.map((s) => s.statement_month))].map(async (m) => [m, await receivedBetween(supabase, `${m}-01`, lastDay(m)).catch(() => null)] as const),
    ),
  );
  const months = statements.map((s) => {
    const ls = linesFor(s.id);
    const sum = summarize(ls);
    const received = app.get(s.statement_month) ?? null;
    const check = received ? crossCheck(ls, received) : null;
    return { s, ls, sum, check };
  });

  return (
    <div className="space-y-6">
      <details id="add-month" className="card group scroll-mt-4 [&:not([open])]:hidden" open={statements.length === 0}>
        <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between [&::-webkit-details-marker]:hidden">
          <h2 className="h2 mb-0">Add a bank statement</h2>
          <span className="text-sm text-slate-500" aria-label="Close">✕</span>
        </summary>
        <div className="mt-3">
          <BankStatementForm accountName={statements.at(-1)?.account_name ?? ""} learned={learned} saved={statements} />
        </div>
      </details>

      {months.length > 0 && (
        <section className="card overflow-x-auto">
          <h2 className="h2 mb-2">Month by month</h2>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-500">
                <th className="py-1 font-normal">Month</th>
                <th className="py-1 text-right font-normal">Money in</th>
                <th className="py-1 text-right font-normal">From customers</th>
                <th className="py-1 text-right font-normal">TOT {TOT_RATE_PCT}%</th>
                <th className="py-1 text-right font-normal">In the app</th>
                <th className="py-1 pr-1 text-right font-normal">Difference</th>
              </tr>
            </thead>
            {yearsOf(months.map((m) => ({ ...m, statement_month: m.s.statement_month }))).map(([year, rows]) => {
              const c = yearColor(year);
              const add = (f: (r: (typeof rows)[number]) => number) => rows.reduce((t, r) => t + f(r), 0);
              return (
                <tbody key={year} className={c.row}>
                  <tr className={c.head}>
                    <td className={`border-l-4 ${c.edge} py-1.5 pl-2 font-semibold`}>{year}</td>
                    <td className="py-1.5 text-right font-semibold tabular-nums">{formatMoney(add((r) => r.sum.moneyInCents))}</td>
                    <td className="py-1.5 text-right font-semibold tabular-nums">{formatMoney(add((r) => r.sum.totBaseCents))}</td>
                    <td className="py-1.5 text-right font-semibold tabular-nums">{formatMoney(add((r) => r.sum.totCents))}</td>
                    <td className="py-1.5 text-right font-semibold tabular-nums">{formatMoney(add((r) => r.check?.appCents ?? 0))}</td>
                    <td className="py-1.5 pr-1" />
                  </tr>
                  {rows.map(({ s, sum, check }) => {
                    const gap = check ? sum.totBaseCents - check.appCents : 0;
                    return (
                      <tr key={s.id} className="border-t border-white/70">
                        <td className={`border-l-4 ${c.edge} py-1.5 pl-2`}><JumpToMonth target={`bank-${s.id}`}>{monthLabel(s.statement_month)}</JumpToMonth></td>
                        <td className="py-1.5 text-right tabular-nums">{formatMoney(sum.moneyInCents)}</td>
                        <td className="py-1.5 text-right tabular-nums">{formatMoney(sum.totBaseCents)}</td>
                        <td className="py-1.5 text-right font-semibold tabular-nums">{formatMoney(sum.totCents)}</td>
                        <td className="py-1.5 text-right tabular-nums">{check ? formatMoney(check.appCents) : "—"}</td>
                        <td className={`py-1.5 pr-1 text-right tabular-nums ${check && differs(sum.totBaseCents, check.appCents) ? "font-semibold text-red-700" : "text-emerald-700"}`}>
                          {!check ? "—" : differs(sum.totBaseCents, check.appCents) ? `${gap > 0 ? "+" : "−"}${formatMoney(Math.abs(gap))}` : "✓"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              );
            })}
          </table>
          <p className="mt-2 text-xs text-slate-500">
            &quot;In the app&quot; is the paid jobs and contract fees marked paid that month. The difference should be zero; open a month to see which payments don&apos;t line up.
          </p>
        </section>
      )}

      {statements.length === 0 && <p className="card text-center text-slate-500">No bank statements yet. Upload last month&apos;s above.</p>}
      <div className="space-y-3">
        {months.map(({ s, ls, sum, check }) => (
          <Statement key={s.id} s={s} lines={ls} sum={sum} check={check} learned={learned} />
        ))}
      </div>
    </div>
  );
}

function Statement({ s, lines, sum, check, learned }: { s: BankStatement; lines: BankLine[]; sum: ReturnType<typeof summarize>; check: CrossCheck | null; learned: LearnedKinds }) {
  const warnings: BankWarning[] = bankWarnings(s, lines);
  if (check && differs(sum.totBaseCents, check.appCents)) {
    warnings.push({
      level: "alert",
      kind: "math",
      label: "Bank and app differ",
      text: `Customer payments in the bank: ${formatMoney(sum.totBaseCents)}. Marked paid in the app: ${formatMoney(check.appCents)}. ${check.bankOnly.length} in the bank only, ${check.appOnly.length} in the app only.`,
    });
  }
  const c = yearColor(s.statement_month.slice(0, 4));
  const cur = (cents: number) => formatMoney(cents, s.currency || "USD");
  const moneyIn = sum.byKind.filter((k) => k.cents > 0);
  const moneyOut = sum.byKind.filter((k) => k.cents <= 0);

  return (
    <details id={`bank-${s.id}`} className={`card group scroll-mt-4 border-l-4 ${c.edge} ${c.row}`}>
      <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        <span className="flex items-center justify-between gap-3">
          <span className="min-w-0">
            <span className="block font-semibold">{monthLabel(s.statement_month)}</span>
            <span className="block truncate text-sm text-slate-500">
              {s.account_name || "Bank account"} · {s.period_start ? `${formatDate(s.period_start)} to ` : ""}{formatDate(s.period_end)}
            </span>
          </span>
          <span className="shrink-0 text-right">
            <span className="block text-lg font-bold">{cur(sum.totCents)}</span>
            <span className="block text-xs text-slate-500">TOT on {cur(sum.totBaseCents)}</span>
          </span>
        </span>
        <WarningBadges warnings={warnings} />
        <span className="mt-2 block text-xs text-slate-500 group-open:hidden">Tap to see the money in and out ▼</span>
      </summary>

      <div className="mt-3 space-y-4 border-t border-slate-100 pt-3">
        <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          <Stat label="Opening balance" value={cur(s.opening_balance_cents)} />
          <Stat label="Money in" value={cur(sum.moneyInCents)} tone="text-green-700" />
          <Stat label="Money out" value={cur(sum.moneyOutCents)} tone="text-red-700" />
          <Stat label="Closing balance" value={cur(s.closing_balance_cents)} />
        </div>

        <div className="rounded-lg border border-orange-200 bg-orange-50 p-3 text-sm text-orange-950">
          <p>
            🧮 <span className="font-semibold">TOT {cur(sum.totCents)}</span>: {TOT_RATE_PCT}% of {cur(sum.totBaseCents)} received from customers.
            {sum.moneyInCents !== sum.totBaseCents && ` The other ${cur(sum.moneyInCents - sum.totBaseCents)} that came in isn't turnover (transfers, owner money, refunds).`}
          </p>
          {check && (
            <p className="mt-1">
              The app has {formatMoney(check.appCents)} marked paid this month (TOT {formatMoney(totOn(check.appCents))}).{" "}
              {differs(sum.totBaseCents, check.appCents) ? (
                <span className="font-semibold text-red-700">They differ by {formatMoney(Math.abs(sum.totBaseCents - check.appCents))}.</span>
              ) : (
                <span className="font-semibold text-emerald-700">✓ They match.</span>
              )}
            </p>
          )}
        </div>

        {check && <CrossCheckList check={check} />}

        <KindList title="Where the money came from" kinds={moneyIn} />
        <KindList title="Where the money went" kinds={moneyOut} />
        {lines.length > 0 && <p className="-mt-2 text-xs text-slate-500">Change what a line is with its dropdown. Only Customer payment lines count for TOT.</p>}

        <details className="rounded-lg border border-slate-200 bg-white p-3">
          <summary className="cursor-pointer font-semibold">✏️ Edit or delete this statement</summary>
          <p className="mt-1 text-xs text-slate-500">Change the totals, any line or what it is, add or remove lines, or upload the PDF again to re-read it.</p>
          <div className="mt-3">
            <BankStatementForm accountName={s.account_name} edit={{ statement: s, lines }} learned={learned} />
          </div>
          <div className="mt-4 border-t border-slate-100 pt-3">
            <ConfirmButton action={deleteBankStatement.bind(null, s.id)} question={`Delete the ${monthLabel(s.statement_month)} bank statement?`} className="btn-danger w-full">
              Delete this statement
            </ConfirmButton>
          </div>
        </details>
      </div>
    </details>
  );
}

/** The payments that don't line up between the bank and the app, so the difference can be explained. */
function CrossCheckList({ check }: { check: CrossCheck }) {
  if (!check.bankOnly.length && !check.appOnly.length) {
    return check.matched.length ? (
      <p className="text-sm text-emerald-700">✓ All {check.matched.length} customer payments match a paid job or contract fee in the app.</p>
    ) : null;
  }
  return (
    <section className="grid gap-3 sm:grid-cols-2">
      <div className="rounded-lg border border-slate-200 bg-white p-3">
        <h3 className="text-sm font-semibold">In the bank, not marked paid in the app ({check.bankOnly.length})</h3>
        {check.bankOnly.length === 0 ? (
          <p className="mt-1 text-xs text-slate-500">None.</p>
        ) : (
          <ul className="mt-1 divide-y divide-slate-100 text-sm">
            {check.bankOnly.map((l) => (
              <li key={l.id} className="flex justify-between gap-2 py-1">
                <span className="min-w-0 truncate">{formatDate(l.posted_on)} · {l.description}</span>
                <span className="shrink-0 tabular-nums">{formatMoney(l.amount_cents)}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-1 text-xs text-slate-500">Mark the job or contract fee paid in the app, or change the line if it isn&apos;t a customer payment.</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-3">
        <h3 className="text-sm font-semibold">Marked paid in the app, not in the bank ({check.appOnly.length})</h3>
        {check.appOnly.length === 0 ? (
          <p className="mt-1 text-xs text-slate-500">None.</p>
        ) : (
          <ul className="mt-1 divide-y divide-slate-100 text-sm">
            {check.appOnly.map((a, i) => (
              <li key={i} className="flex justify-between gap-2 py-1">
                <span className="min-w-0 truncate">{formatDate(a.paidOn)} · {a.label}</span>
                <span className="shrink-0 tabular-nums">{formatMoney(a.cents)}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-1 text-xs text-slate-500">Paid in cash, paid to another account, or marked paid on the wrong date.</p>
      </div>
      {check.matched.length > 0 && <p className="text-xs text-slate-500 sm:col-span-2">{check.matched.length} other payments match.</p>}
    </section>
  );
}

function KindList({ title, kinds }: { title: string; kinds: ReturnType<typeof summarize>["byKind"] }) {
  if (!kinds.length) return null;
  return (
    <section>
      <h3 className="mb-1 font-semibold">{title}</h3>
      <ul className="space-y-1">
        {kinds.map((k) => (
          <li key={k.kind}>
            <details className="rounded-lg bg-white px-2 py-1">
              <summary className="flex cursor-pointer list-none items-baseline justify-between gap-2 text-sm [&::-webkit-details-marker]:hidden">
                <span>
                  {k.kind === TOT_KIND ? "🧮 " : ""}{k.kind} <span className="text-slate-500">· {k.count}</span>
                </span>
                <span className={`font-semibold tabular-nums ${k.cents > 0 ? "text-green-700" : ""}`}>{formatMoney(Math.abs(k.cents))}</span>
              </summary>
              <ul className="mt-1 divide-y divide-slate-100 pl-2">
                {k.lines.map((l) => (
                  <li key={l.id} className="flex items-start justify-between gap-3 py-1.5 text-sm">
                    <span className="min-w-0">
                      <span className="block truncate">{l.description}</span>
                      <span className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        {formatDate(l.posted_on)}
                        {l.notes ? ` · ${l.notes}` : ""}
                        <KindSelect id={l.id} kind={l.kind} cents={l.amount_cents} />
                      </span>
                    </span>
                    <span className={`shrink-0 font-semibold tabular-nums ${l.amount_cents > 0 ? "text-green-700" : ""}`}>{formatMoney(l.amount_cents)}</span>
                  </li>
                ))}
              </ul>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Stat({ label, value, tone = "" }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-lg bg-white p-2">
      <p className="text-xs text-slate-500">{label}</p>
      <p className={`font-bold tabular-nums ${tone}`}>{value}</p>
    </div>
  );
}
