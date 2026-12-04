import Anthropic from "@anthropic-ai/sdk";
import { BANK_KINDS, REVIEW_KIND } from "@/lib/bank";

/** What a scanned bank statement fills in. Money is in the account's currency; money out is negative. */
export type ScannedBankStatement = {
  account_name: string;
  period_start: string;
  period_end: string;
  currency: string;
  opening_balance: number;
  money_in: number;
  money_out: number;
  closing_balance: number;
  lines: { posted_on: string; description: string; amount: number; kind: string; notes: string }[];
};

const KINDS = BANK_KINDS.filter((k) => k !== REVIEW_KIND);

const SCHEMA = {
  type: "object",
  properties: {
    is_statement: { type: "boolean", description: "False if the file is not a bank account statement, or is unreadable." },
    account_name: { type: "string", description: "Bank and the last 4 digits of the account, e.g. 'WIB business account ending 4567'." },
    period_start: { type: "string", description: "First day the statement covers, as YYYY-MM-DD, or empty." },
    period_end: { type: "string", description: "Last day the statement covers (or the statement date), as YYYY-MM-DD." },
    currency: { type: "string", description: "Currency code of the account, e.g. USD, ANG, XCG, EUR." },
    opening_balance: { type: "number" },
    money_in: { type: "number", description: "Total deposits/credits printed on the statement, positive. 0 if not printed." },
    money_out: { type: "number", description: "Total withdrawals/debits printed on the statement, positive. 0 if not printed." },
    closing_balance: { type: "number" },
    lines: {
      type: "array",
      description: "Every transaction line on every page, in order. Leave out running-balance-only rows and page totals.",
      items: {
        type: "object",
        properties: {
          posted_on: { type: "string", description: "Date as YYYY-MM-DD." },
          description: { type: "string", description: "The description exactly as printed, including the payer or payee name." },
          amount: { type: "number", description: "Positive for money in (deposit, credit), negative for money out (withdrawal, debit, fee)." },
          kind: {
            type: "string",
            enum: KINDS,
            description:
              "What the line is. Money in from a customer or client for work or goods is 'Customer payment'. Money moved from another account of the same company, money the owner put in, a loan, and a reversed or refunded payment are NOT customer payments. Money out goes in one of the money-out kinds.",
          },
          notes: { type: "string", description: "Anything useful, e.g. a reference or a foreign amount. Empty if none." },
        },
        required: ["posted_on", "description", "amount", "kind", "notes"],
        additionalProperties: false,
      },
    },
  },
  required: ["is_statement", "account_name", "period_start", "period_end", "currency", "opening_balance", "money_in", "money_out", "closing_balance", "lines"],
  additionalProperties: false,
};

const PROMPT = `This is a monthly business bank account statement for Swiftnet I.T., a small IT services company in Sint Maarten. Read every transaction line on every page and the statement totals. Copy amounts exactly as printed, and make money out negative. The company pays turnover tax (TOT) on money received from customers, so sort each deposit carefully: only real customer payments are 'Customer payment'.`;

/** Reads a bank statement PDF or image (a data URL) with Claude, or returns an error to show. Nothing is saved. */
export async function scanBankStatementFile(dataUrl: string): Promise<ScannedBankStatement | { error: string }> {
  if (!process.env.ANTHROPIC_API_KEY) return { error: "Statement reading isn't set up yet: ANTHROPIC_API_KEY is missing in Vercel." };
  const client = new Anthropic();
  const data = dataUrl.slice(dataUrl.indexOf(",") + 1);
  // Streamed, since a long statement can take a while and a quiet connection may be cut before the answer comes back.
  const response = await client.beta.messages.stream({
    model: "claude-opus-5-5",
    max_tokens: 32000,
    // If the model declines, the API retries on Anthropic's recommended fallback model.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
    messages: [
      {
        role: "user",
        content: [
          dataUrl.startsWith("data:application/pdf")
            ? { type: "document", source: { type: "base64", media_type: "application/pdf", data } }
            : { type: "image", source: { type: "base64", media_type: "image/jpeg", data } },
          { type: "text", text: PROMPT },
        ],
      },
    ],
  }).finalMessage();
  if (response.stop_reason === "max_tokens") return { error: "The statement was too long to read in one go. Please enter it by hand." };
  const text = response.content.find((b) => b.type === "text")?.text;
  if (response.stop_reason === "refusal" || !text) return { error: "The statement couldn't be read. Please enter it by hand." };
  const scanned = JSON.parse(text) as ScannedBankStatement & { is_statement: boolean };
  if (!scanned.is_statement) return { error: "That doesn't look like a bank statement." };
  const day = (s: string) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "");
  return {
    ...scanned,
    currency: (scanned.currency || "USD").toUpperCase().slice(0, 3),
    period_start: day(scanned.period_start),
    period_end: day(scanned.period_end),
    lines: scanned.lines.filter((l) => l.description && l.amount).map((l) => ({ ...l, posted_on: day(l.posted_on) })),
  };
}
