import { merchantPattern, monthForStatementDate, monthLabel } from "./card";
import { TOT_RATE_PCT } from "./types";

export { monthForStatementDate, monthLabel };

/**
 * Office > Bank statements: the business bank account, month by month. Money in is positive, money out negative.
 * TOT is worked out on the money that came in from customers ("Customer payment" lines) only: transfers between our own
 * accounts, money the owner put in, loans and refunds are not turnover.
 */
export const TOT_KIND = "Customer payment";
export const REVIEW_KIND = "To review";
export const MONEY_IN_KINDS = [TOT_KIND, "Transfer from own account", "Owner money or loan", "Refund or reversal", "Other money in"] as const;
export const MONEY_OUT_KINDS = [
  "Supplier or purchase",
  "Salaries and payroll",
  "Rent and utilities",
  "Insurance",
  "Employee reimbursable expense",
  "Donations",
  "Accounting",
  "Credit card payment",
  "Taxes",
  "Bank fees",
  "Transfer to own account",
  "Owner withdrawal",
  "Other money out",
] as const;
export const BANK_KINDS = [...MONEY_IN_KINDS, ...MONEY_OUT_KINDS, REVIEW_KIND] as const;

export type BankStatement = {
  id: string;
  account_name: string;
  statement_month: string;
  period_start: string | null;
  period_end: string;
  currency: string;
  opening_balance_cents: number;
  money_in_cents: number;
  money_out_cents: number;
  closing_balance_cents: number;
  notes: string;
};

export type BankLine = { id: string; statement_id: string; posted_on: string; description: string; kind: string; amount_cents: number; notes: string };

/** A best guess at what a line is, from its description and sign. Picked by hand later wins (see `pickKind`). */
export function guessKind(description: string, cents: number): string {
  const d = description.toUpperCase();
  if (cents >= 0) {
    if (/REVERS|REFUND|RETURN|CHARGEBACK/.test(d)) return "Refund or reversal";
    if (/INTEREST/.test(d)) return "Other money in";
    if (/LOAN|CAPITAL|OWNER/.test(d)) return "Owner money or loan";
    if (/OWN ACC|BETWEEN ACC|FROM SAVINGS|FROM ACC/.test(d)) return "Transfer from own account";
    return TOT_KIND;
  }
  if (/\bFEE\b|FEES|SERVICE CHARGE|COMMISSION|MAINTENANCE|INTEREST/.test(d)) return "Bank fees";
  if (/CREDIT CARD|CARD PAYMENT|VISA|MASTERCARD|AMEX/.test(d)) return "Credit card payment";
  if (/\bTAX|BELASTING|RECEIVER|TOT\b|WAGE TAX/.test(d)) return "Taxes";
  if (/SALARY|SALARIES|PAYROLL|WAGES|SZV|SVB/.test(d)) return "Salaries and payroll";
  if (/INSURANCE|ASSURANTIE|NAGICO|ENNIA|GUARDIAN|FATUM/.test(d)) return "Insurance";
  if (/ACCOUNTING|ACCOUNTANT|BOOKKEEP|AUDIT/.test(d)) return "Accounting";
  if (/DONATION|CHARITY|FOUNDATION|STICHTING/.test(d)) return "Donations";
  if (/REIMBURS|EXPENSE CLAIM/.test(d)) return "Employee reimbursable expense";
  if (/GEBE|\bRENT\b|ELECTRIC|WATER|TELEM|FLOW|INTERNET/.test(d)) return "Rent and utilities";
  if (/OWN ACC|BETWEEN ACC|TO SAVINGS/.test(d)) return "Transfer to own account";
  return "Supplier or purchase";
}

export type LearnedKinds = Record<string, string>;

/** The kind picked last time for each description, so the next statement starts with it. "To review" is never learned. */
export function learnKinds(lines: { description: string; kind: string; amount_cents: number }[]): LearnedKinds {
  const learned: LearnedKinds = {};
  for (const l of lines) {
    if (l.kind === REVIEW_KIND) continue;
    const key = `${l.amount_cents >= 0 ? "in" : "out"}:${merchantPattern(l.description)}`;
    if (key.length > 4) learned[key] = l.kind;
  }
  return learned;
}

export function pickKind(description: string, cents: number, learned: LearnedKinds = {}, suggested?: string): string {
  const learnedKind = learned[`${cents >= 0 ? "in" : "out"}:${merchantPattern(description)}`];
  if (learnedKind) return learnedKind;
  const valid = (BANK_KINDS as readonly string[]).includes(suggested ?? "") && suggested !== REVIEW_KIND;
  // A suggestion only counts if it fits the sign: money in can't be a supplier payment.
  const fits = valid && (cents >= 0 ? (MONEY_IN_KINDS as readonly string[]) : (MONEY_OUT_KINDS as readonly string[])).includes(suggested!);
  return fits ? suggested! : guessKind(description, cents);
}

export type BankSummary = {
  moneyInCents: number;
  moneyOutCents: number;
  /** Money in from customers: what TOT is worked out on. */
  totBaseCents: number;
  totCents: number;
  byKind: { kind: string; cents: number; count: number; lines: BankLine[] }[];
};

export const totOn = (cents: number) => Math.round((cents * TOT_RATE_PCT) / 100);

export function summarize(lines: BankLine[]): BankSummary {
  const moneyInCents = lines.filter((l) => l.amount_cents > 0).reduce((t, l) => t + l.amount_cents, 0);
  const moneyOutCents = -lines.filter((l) => l.amount_cents < 0).reduce((t, l) => t + l.amount_cents, 0);
  const totBaseCents = lines.filter((l) => l.amount_cents > 0 && l.kind === TOT_KIND).reduce((t, l) => t + l.amount_cents, 0);
  const groups = new Map<string, BankLine[]>();
  for (const l of lines) groups.set(l.kind, [...(groups.get(l.kind) ?? []), l]);
  const byKind = [...groups.entries()]
    .map(([kind, ls]) => ({ kind, lines: ls, count: ls.length, cents: ls.reduce((t, l) => t + l.amount_cents, 0) }))
    .sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents));
  return { moneyInCents, moneyOutCents, totBaseCents, totCents: totOn(totBaseCents), byKind };
}

export type BankWarningKind = "math" | "review" | "notcounted" | "large" | "empty" | "uncategorized";
export type BankWarning = { level: "alert" | "check"; kind: BankWarningKind; label: string; text: string };

const usd = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const shortDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
/** A single deposit this big is worth a second look before it's taxed. */
export const LARGE_DEPOSIT_CENTS = 500_000;

/** What to check on a month before trusting its TOT. */
export function bankWarnings(s: BankStatement, lines: BankLine[]): BankWarning[] {
  const out: BankWarning[] = [];
  const review = lines.filter((l) => l.kind === REVIEW_KIND);
  if (review.length) {
    out.push({ level: "alert", kind: "review", label: `${review.length} to review`, text: `Marked to review: ${review.map((l) => `${l.description} ${usd(l.amount_cents)} on ${shortDay(l.posted_on)}`).join("; ")}.` });
  }
  const expected = s.opening_balance_cents + s.money_in_cents - s.money_out_cents;
  if ((s.opening_balance_cents || s.closing_balance_cents) && Math.abs(expected - s.closing_balance_cents) > 1) {
    out.push({ level: "alert", kind: "math", label: "Balance doesn't add up", text: `${usd(s.opening_balance_cents)} + ${usd(s.money_in_cents)} in - ${usd(s.money_out_cents)} out = ${usd(expected)}, but the statement says ${usd(s.closing_balance_cents)}.` });
  }
  if (!lines.length) {
    out.push({ level: "check", kind: "empty", label: "No lines", text: "No lines saved for this statement, so TOT can't be worked out." });
    return out;
  }
  const { moneyInCents, moneyOutCents } = summarize(lines);
  if (s.money_in_cents && moneyInCents !== s.money_in_cents) out.push({ level: "alert", kind: "math", label: "Money in doesn't match", text: `The lines add up to ${usd(moneyInCents)} in, but the statement says ${usd(s.money_in_cents)}. A deposit may be missing or misread, which changes the TOT.` });
  if (s.money_out_cents && moneyOutCents !== s.money_out_cents) out.push({ level: "alert", kind: "math", label: "Money out doesn't match", text: `The lines add up to ${usd(moneyOutCents)} out, but the statement says ${usd(s.money_out_cents)}.` });
  const notCounted = lines.filter((l) => l.amount_cents > 0 && l.kind !== TOT_KIND && l.kind !== REVIEW_KIND);
  if (notCounted.length) {
    out.push({
      level: "check",
      kind: "notcounted",
      label: `${usd(notCounted.reduce((t, l) => t + l.amount_cents, 0))} not taxed`,
      text: `Money in left out of TOT: ${notCounted.map((l) => `${l.description} ${usd(l.amount_cents)} (${l.kind})`).join("; ")}. Make sure none of it is a customer payment.`,
    });
  }
  for (const l of lines.filter((l) => l.amount_cents >= LARGE_DEPOSIT_CENTS && l.kind === TOT_KIND)) {
    out.push({ level: "check", kind: "large", label: `Large deposit ${usd(l.amount_cents)}`, text: `${l.description} ${usd(l.amount_cents)} on ${shortDay(l.posted_on)} is counted for TOT. Check it's really a customer payment.` });
  }
  const other = lines.filter((l) => l.kind === "Other money in" || l.kind === "Other money out");
  if (other.length) out.push({ level: "check", kind: "uncategorized", label: `${other.length} not sorted`, text: `${other.length} ${other.length === 1 ? "line is" : "lines are"} marked Other. Pick what they are.` });
  return out;
}

/** A payment the app has marked as received (a paid job or a contract fee). */
export type AppPayment = { label: string; paidOn: string; cents: number };

export type CrossCheck = {
  matched: { bank: BankLine; app: AppPayment }[];
  /** Customer payments in the bank that no paid job or contract fee in the app matches. */
  bankOnly: BankLine[];
  /** Payments marked received in the app that no customer payment in the bank matches. */
  appOnly: AppPayment[];
  bankCents: number;
  appCents: number;
};

const dayGap = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000 || 0;

/**
 * Lines up the month's customer payments in the bank with the payments marked received in the app, by amount (the
 * closest date wins when the same amount comes up twice). Whatever is left over on either side explains the difference.
 */
export function crossCheck(lines: BankLine[], app: AppPayment[]): CrossCheck {
  const deposits = lines.filter((l) => l.amount_cents > 0 && l.kind === TOT_KIND);
  const left = [...app];
  const matched: CrossCheck["matched"] = [];
  const bankOnly: BankLine[] = [];
  for (const d of [...deposits].sort((a, b) => a.posted_on.localeCompare(b.posted_on))) {
    let best = -1;
    for (let i = 0; i < left.length; i++) {
      if (left[i].cents !== d.amount_cents) continue;
      if (best < 0 || dayGap(left[i].paidOn, d.posted_on) < dayGap(left[best].paidOn, d.posted_on)) best = i;
    }
    if (best < 0) bankOnly.push(d);
    else matched.push({ bank: d, app: left.splice(best, 1)[0] });
  }
  return {
    matched,
    bankOnly,
    appOnly: left,
    bankCents: deposits.reduce((t, l) => t + l.amount_cents, 0),
    appCents: app.reduce((t, a) => t + a.cents, 0),
  };
}
