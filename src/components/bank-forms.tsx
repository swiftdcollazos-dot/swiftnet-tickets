"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { findScannedBankStatement, saveBankStatement, scanBankStatement, setBankLineKind, type BankStatementInput } from "@/app/bank-actions";
import { BANK_KINDS, MONEY_IN_KINDS, MONEY_OUT_KINDS, REVIEW_KIND, TOT_KIND, monthForStatementDate, monthLabel, pickKind, totOn, type BankLine, type BankStatement, type LearnedKinds } from "@/lib/bank";
import { pdfToJpeg } from "@/lib/pdf-to-image";
import { fileHash, readAsDataUrl } from "@/components/card-forms";

const PDF_MAX_BYTES = 2_000_000;
type Line = BankStatementInput["lines"][number] & { key: number };

let nextKey = 1;
const blankLine = (l?: Partial<Line>): Line => ({ posted_on: "", description: "", amount: "", kind: TOT_KIND, notes: "", ...l, key: nextKey++ });
const toCents = (s: string) => Math.round((Number(s.replace(/[$,\s]/g, "")) || 0) * 100);
const show = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const money = (n: number) => (n ? n.toFixed(2) : "");
const cents2 = (c: number) => (c ? (c / 100).toFixed(2) : "");

/** The kinds that fit a line: money in or money out, plus To review. */
const kindsFor = (cents: number) => [...(cents >= 0 ? MONEY_IN_KINDS : MONEY_OUT_KINDS), REVIEW_KIND];

/**
 * Add a month: upload the bank statement PDF to read every line, or type it in. Saving the same account and month
 * again replaces it. With `edit`, it opens a saved statement to change anything.
 */
export function BankStatementForm({ accountName, edit, learned = {}, saved = [] }: {
  accountName: string;
  edit?: { statement: BankStatement; lines: BankLine[] };
  learned?: LearnedKinds;
  saved?: { account_name: string; statement_month: string }[];
}) {
  const router = useRouter();
  const file = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const id = edit ? edit.statement.id : "new";
  const [busy, setBusy] = useState<"" | "reading" | "saving">("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [hash, setHash] = useState("");
  const [repeat, setRepeat] = useState<File | null>(null);
  const st = edit?.statement;
  const [v, setV] = useState({
    account_name: st?.account_name ?? accountName, statement_month: st?.statement_month ?? "", period_start: st?.period_start ?? "",
    period_end: st?.period_end ?? "", currency: st?.currency ?? "USD", opening_balance: cents2(st?.opening_balance_cents ?? 0),
    money_in: cents2(st?.money_in_cents ?? 0), money_out: cents2(st?.money_out_cents ?? 0), closing_balance: cents2(st?.closing_balance_cents ?? 0),
  });
  const [lines, setLines] = useState<Line[]>(() =>
    (edit?.lines ?? []).map((l) => blankLine({ posted_on: l.posted_on, description: l.description, amount: (l.amount_cents / 100).toFixed(2), kind: l.kind, notes: l.notes })),
  );
  const set = (key: keyof typeof v) => (e: { target: { value: string } }) =>
    setV((old) => {
      const next = { ...old, [key]: e.target.value };
      if (key === "period_end" && !old.statement_month) next.statement_month = monthForStatementDate(e.target.value);
      return next;
    });
  const setLine = (key: number, field: keyof Line) => (e: { target: { value: string } }) =>
    setLines((ls) => ls.map((l) => {
      if (l.key !== key) return l;
      const next = { ...l, [field]: e.target.value };
      // A new description or a sign change picks the kind again, until it's picked by hand.
      if ((field === "description" || field === "amount") && l.kind === pickKind(l.description, toCents(l.amount), learned)) next.kind = pickKind(next.description, toCents(next.amount), learned);
      return next;
    }));

  async function onFile(f: File | undefined, anyway = false) {
    if (!f) return;
    setMessage(null);
    setRepeat(null);
    setBusy("reading");
    try {
      const h = await fileHash(f).catch(() => "");
      setHash(h);
      const before = h && !anyway ? await findScannedBankStatement(h) : null;
      if (before) {
        setRepeat(f);
        setMessage({ ok: false, text: `This file was already scanned and saved as ${monthLabel(before.statement_month)}${before.account_name ? ` (${before.account_name})` : ""}. Nothing was read.` });
        return;
      }
      const isPdf = f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf");
      const dataUrl = isPdf && f.size <= PDF_MAX_BYTES
        ? (await readAsDataUrl(f)).replace(/^data:[^;]*;/, "data:application/pdf;")
        : isPdf ? (await pdfToJpeg(f)).dataUrl : (await readAsDataUrl(f));
      if (!isPdf && !dataUrl.startsWith("data:image/jpeg")) {
        setMessage({ ok: false, text: "Please upload the statement as a PDF or a JPEG photo." });
        return;
      }
      const r = await scanBankStatement(dataUrl);
      if ("error" in r) {
        setMessage({ ok: false, text: r.error });
        return;
      }
      setV({
        // Keep the account's existing name so the same month is replaced, not added twice.
        account_name: accountName || r.account_name,
        statement_month: monthForStatementDate(r.period_end),
        period_start: r.period_start,
        period_end: r.period_end,
        currency: r.currency,
        opening_balance: money(r.opening_balance),
        money_in: money(r.money_in),
        money_out: money(r.money_out),
        closing_balance: money(r.closing_balance),
      });
      setLines(r.lines.map((l) => blankLine({ ...l, amount: l.amount.toFixed(2) })));
      setMessage({ ok: true, text: `Read ${r.lines.length} lines. Check which deposits are customer payments, then Save.` });
    } catch {
      setMessage({ ok: false, text: "That file couldn't be read. Please try another, or enter it by hand." });
    } finally {
      setBusy("");
      if (file.current) file.current.value = "";
    }
  }

  async function save() {
    setBusy("saving");
    setMessage(null);
    const r = await saveBankStatement({ ...v, file_hash: hash || undefined, lines: lines.map((l) => ({ posted_on: l.posted_on, description: l.description, amount: l.amount, kind: l.kind, notes: l.notes })) }, edit ? edit.statement.id : null);
    setBusy("");
    if ("error" in r) return setMessage({ ok: false, text: r.error });
    setMessage({ ok: true, text: edit ? "Changes saved." : "Saved." });
    router.refresh();
    const box = root.current?.closest("details");
    if (box) box.open = false;
    if (edit) box?.parentElement?.closest("details")?.scrollIntoView({ behavior: "smooth", block: "start" });
    else {
      setLines([]);
      setHash("");
      setV((old) => ({ ...old, statement_month: "", period_start: "", period_end: "", opening_balance: "", money_in: "", money_out: "", closing_balance: "" }));
    }
  }

  const replaces = !edit && !!v.statement_month && saved.some((x) => x.statement_month === v.statement_month && x.account_name.trim() === v.account_name.trim());
  const lineIn = lines.reduce((s, l) => s + Math.max(0, toCents(l.amount)), 0);
  const lineOut = -lines.reduce((s, l) => s + Math.min(0, toCents(l.amount)), 0);
  const totBase = lines.filter((l) => l.kind === TOT_KIND).reduce((s, l) => s + Math.max(0, toCents(l.amount)), 0);
  const mismatch = lines.length > 0 && ((v.money_in && toCents(v.money_in) !== lineIn) || (v.money_out && toCents(v.money_out) !== lineOut));

  const field = (key: keyof typeof v, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div>
      <label className="label label-money" htmlFor={`bk-${id}-${key}`}>{label}</label>
      <input className="input" id={`bk-${id}-${key}`} value={v[key]} onChange={set(key)} inputMode="decimal" {...props} />
    </div>
  );

  return (
    <div ref={root} className="space-y-3">
      <input ref={file} type="file" accept="application/pdf,image/jpeg" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} />
      <button type="button" className="btn w-full" disabled={!!busy} onClick={() => file.current?.click()}>
        📎 {busy === "reading" ? "Reading statement…" : "Upload bank statement PDF"}
      </button>
      <p className="text-center text-xs text-slate-500">or type it in below</p>

      <div className="grid grid-cols-2 gap-2">
        <div className="col-span-2">
          <label className="label label-who" htmlFor={`bk-${id}-account`}>Account</label>
          <input className="input" id={`bk-${id}-account`} value={v.account_name} onChange={set("account_name")} placeholder="e.g. WIB business account ending 4567" />
        </div>
        <div>
          <label className="label label-when" htmlFor={`bk-${id}-period_start`}>From</label>
          <input className="input" type="date" id={`bk-${id}-period_start`} value={v.period_start} onChange={set("period_start")} />
        </div>
        <div>
          <label className="label label-when" htmlFor={`bk-${id}-period_end`}>To</label>
          <input className="input" type="date" id={`bk-${id}-period_end`} value={v.period_end} onChange={set("period_end")} />
        </div>
        <div>
          <label className="label label-when" htmlFor={`bk-${id}-statement_month`}>Month</label>
          <input className="input" type="month" id={`bk-${id}-statement_month`} value={v.statement_month} onChange={set("statement_month")} />
        </div>
        {field("currency", "Currency", { inputMode: "text", maxLength: 3 })}
        {field("opening_balance", "Opening balance")}
        {field("closing_balance", "Closing balance")}
        {field("money_in", "Total money in", { placeholder: lines.length ? (lineIn / 100).toFixed(2) : "" })}
        {field("money_out", "Total money out", { placeholder: lines.length ? (lineOut / 100).toFixed(2) : "" })}
      </div>

      <div>
        <p className="label">Lines ({lines.length})</p>
        <ul className="space-y-2">
          {lines.map((l) => (
            <li key={l.key} className={`grid grid-cols-6 gap-1 rounded-lg border p-2 ${toCents(l.amount) > 0 && l.kind === TOT_KIND ? "border-emerald-200" : "border-slate-200"}`}>
              <input className="input col-span-2 text-sm" type="date" aria-label="Date" value={l.posted_on} onChange={setLine(l.key, "posted_on")} />
              <input className="input col-span-4 text-sm" aria-label="Description" placeholder="Description" value={l.description} onChange={setLine(l.key, "description")} />
              <input className="input col-span-2 text-sm" inputMode="decimal" aria-label="Amount" placeholder="Amount" value={l.amount} onChange={setLine(l.key, "amount")} />
              <select className="input col-span-3 text-sm" aria-label="What it is" value={l.kind} onChange={setLine(l.key, "kind")}>
                {[...new Set([...kindsFor(toCents(l.amount)), l.kind])].map((k) => <option key={k}>{k}</option>)}
              </select>
              <button type="button" className="btn-light col-span-1 text-sm" aria-label="Remove line" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>✕</button>
            </li>
          ))}
        </ul>
        <button type="button" className="btn-light mt-2 w-full" onClick={() => setLines((ls) => [...ls, blankLine()])}>+ Add line</button>
        <p className="mt-1 text-xs text-slate-500">Money in is positive; use a minus sign for money out, e.g. -250.00. Only Customer payment lines count for TOT.</p>
        {lines.length > 0 && (
          <p className={`mt-1 text-sm ${mismatch ? "font-semibold text-red-700" : "text-slate-600"}`}>
            Lines add up to {show(lineIn)} in and {show(lineOut)} out{mismatch ? ", which doesn't match the totals above." : "."} TOT: {show(totOn(totBase))} on {show(totBase)} from customers.
          </p>
        )}
      </div>

      {message && <p className={`text-sm ${message.ok ? "text-green-700" : "text-red-700"}`}>{message.text}</p>}
      {repeat && <button type="button" className="btn-light w-full" disabled={!!busy} onClick={() => onFile(repeat, true)}>Scan it anyway</button>}
      {replaces && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900">
          {monthLabel(v.statement_month)} is already saved for this account. Saving will replace it.
        </p>
      )}
      <button type="button" className="btn w-full" disabled={!!busy} onClick={save}>
        {busy === "saving" ? "Saving…" : edit ? "Save changes" : replaces ? `Replace ${monthLabel(v.statement_month)}` : "Save statement"}
      </button>
    </div>
  );
}

/** Changes what one saved line is, right away (this changes the month's TOT). */
export function KindSelect({ id, kind, cents }: { id: string; kind: string; cents: number }) {
  const [pending, start] = useTransition();
  const options = [...new Set([...kindsFor(cents), (BANK_KINDS as readonly string[]).includes(kind) ? kind : REVIEW_KIND])];
  return (
    <select
      className="rounded border border-slate-200 bg-white px-1 py-0.5 text-xs text-slate-600"
      aria-label="What it is"
      defaultValue={kind}
      disabled={pending}
      onChange={(e) => {
        const value = e.target.value;
        start(() => setBankLineKind(id, value));
      }}
    >
      {options.map((k) => <option key={k}>{k}</option>)}
    </select>
  );
}
