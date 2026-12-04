"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/supabase/server";
import { isOwner } from "@/lib/owner";
import { parseMoney } from "@/lib/billing";
import { BANK_KINDS, learnKinds, pickKind } from "@/lib/bank";
import { scanBankStatementFile, type ScannedBankStatement } from "@/lib/bank-scan";

// Office > Bank statements. Owner only, like the TOT.

async function requireOwner() {
  const session = await requireUser();
  if (!isOwner(session.user.email)) throw new Error("Only the owner can see the bank statements.");
  return session;
}

const isStatementFile = (dataUrl: string) =>
  (dataUrl.startsWith("data:image/jpeg;base64,") || dataUrl.startsWith("data:application/pdf;base64,")) && dataUrl.length <= 3_000_000;
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const bankKind = (k: string) => ((BANK_KINDS as readonly string[]).includes(k) ? k : "Other money in");

/** Before reading: has this exact file been saved already? Returns its month and account, or null. */
export async function findScannedBankStatement(fileHash: string): Promise<{ statement_month: string; account_name: string } | null> {
  const { supabase } = await requireOwner();
  if (!/^[0-9a-f]{64}$/.test(fileHash)) return null;
  const { data, error } = await supabase.from("bank_statements").select("statement_month, account_name").eq("file_hash", fileHash).limit(1).maybeSingle();
  return error || !data ? null : data;
}

/** Reads a bank statement and sorts its lines, using the kinds picked by hand on earlier statements. Nothing is saved. */
export async function scanBankStatement(dataUrl: string): Promise<ScannedBankStatement | { error: string }> {
  const { supabase } = await requireOwner();
  if (!isStatementFile(dataUrl)) return { error: "That file couldn't be used. Please try another." };
  try {
    const scanned = await scanBankStatementFile(dataUrl);
    if ("error" in scanned) return scanned;
    const { data: past } = await supabase.from("bank_transactions").select("description, kind, amount_cents").order("posted_on");
    const learned = learnKinds(past ?? []);
    return { ...scanned, lines: scanned.lines.map((l) => ({ ...l, kind: pickKind(l.description, Math.round(l.amount * 100), learned, l.kind) })) };
  } catch (e) {
    console.error("scanBankStatement", e);
    const detail = e instanceof Error ? e.message : String(e);
    return { error: `Reading the statement didn't work this time. Please try again or enter it by hand. (${detail.slice(0, 300)})` };
  }
}

export type BankStatementInput = {
  file_hash?: string;
  account_name: string;
  statement_month: string;
  period_start: string;
  period_end: string;
  currency: string;
  opening_balance: string;
  money_in: string;
  money_out: string;
  closing_balance: string;
  lines: { posted_on: string; description: string; amount: string; kind: string; notes: string }[];
};

/** Saves a month's bank statement and its lines. Saving the same account and month again replaces it. */
export async function saveBankStatement(input: BankStatementInput, editId: string | null = null): Promise<{ error: string } | { id: string }> {
  const { supabase } = await requireOwner();
  const month = String(input.statement_month ?? "").trim();
  if (!/^\d{4}-\d{2}$/.test(month)) return { error: "Pick the month the statement is for." };
  if (!isDay(input.period_end)) return { error: "Enter the last day the statement covers." };
  const lines = (input.lines ?? [])
    .map((l) => ({
      posted_on: isDay(l.posted_on) ? l.posted_on : input.period_end,
      description: String(l.description ?? "").trim(),
      kind: bankKind(String(l.kind ?? "")),
      amount_cents: parseMoney(l.amount),
      notes: String(l.notes ?? "").trim(),
    }))
    .filter((l) => l.description && l.amount_cents);
  const lineIn = lines.filter((l) => l.amount_cents > 0).reduce((s, l) => s + l.amount_cents, 0);
  const lineOut = -lines.filter((l) => l.amount_cents < 0).reduce((s, l) => s + l.amount_cents, 0);
  const fields = {
    account_name: String(input.account_name ?? "").trim(),
    statement_month: month,
    period_start: isDay(input.period_start) ? input.period_start : null,
    period_end: input.period_end,
    currency: (String(input.currency ?? "").trim().toUpperCase() || "USD").slice(0, 3),
    opening_balance_cents: parseMoney(input.opening_balance),
    // Totals left empty are worked out from the lines.
    money_in_cents: input.money_in ? Math.abs(parseMoney(input.money_in)) : lineIn,
    money_out_cents: input.money_out ? Math.abs(parseMoney(input.money_out)) : lineOut,
    closing_balance_cents: parseMoney(input.closing_balance),
    ...(/^[0-9a-f]{64}$/.test(input.file_hash ?? "") ? { file_hash: input.file_hash } : {}),
  };
  const { data: same } = await supabase.from("bank_statements").select("id").eq("account_name", fields.account_name).eq("statement_month", month).maybeSingle();
  if (editId && same && same.id !== editId) return { error: "There's already a statement for that account and month. Delete one of them first." };
  const existing = editId ? { id: editId } : same;
  const saved = existing
    ? await supabase.from("bank_statements").update(fields).eq("id", existing.id).select("id").single()
    : await supabase.from("bank_statements").insert(fields).select("id").single();
  if (saved.error) return { error: saved.error.message };
  const id = saved.data.id as string;
  const { error: delError } = await supabase.from("bank_transactions").delete().eq("statement_id", id);
  if (delError) return { error: delError.message };
  if (lines.length) {
    const { error } = await supabase.from("bank_transactions").insert(lines.map((l) => ({ ...l, statement_id: id })));
    if (error) return { error: error.message };
  }
  revalidatePath("/office/bank");
  revalidatePath("/office");
  return { id };
}

/** Changes what one line is, e.g. marks a deposit as a transfer so it leaves the TOT. */
export async function setBankLineKind(id: string, kind: string) {
  const { supabase } = await requireOwner();
  const { error } = await supabase.from("bank_transactions").update({ kind: bankKind(kind) }).eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/office/bank");
  revalidatePath("/office");
}

export async function deleteBankStatement(id: string) {
  const { supabase } = await requireOwner();
  const { error } = await supabase.from("bank_statements").delete().eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/office/bank");
  revalidatePath("/office");
}
