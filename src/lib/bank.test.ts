import { describe, expect, it } from "vitest";
import { bankWarnings, crossCheck, guessKind, learnKinds, pickKind, summarize, TOT_KIND, type BankLine, type BankStatement } from "./bank";

const line = (description: string, cents: number, kind = guessKind(description, cents), posted_on = "2026-11-10"): BankLine => ({
  id: description + cents + posted_on, statement_id: "s", posted_on, description, kind, amount_cents: cents, notes: "",
});
const st = (over: Partial<BankStatement> = {}): BankStatement => ({
  id: "s", account_name: "WIB 4567", statement_month: "2026-11", period_start: "2026-11-01", period_end: "2026-11-30", currency: "USD",
  opening_balance_cents: 100000, money_in_cents: 300000, money_out_cents: 50000, closing_balance_cents: 350000, notes: "", ...over,
});

describe("guessKind", () => {
  it("sorts common lines", () => {
    expect(guessKind("DEPOSIT ACME NV INV 1023", 120000)).toBe(TOT_KIND);
    expect(guessKind("TRANSFER FROM OWN ACC 1234", 50000)).toBe("Transfer from own account");
    expect(guessKind("PAYMENT REVERSAL", 5000)).toBe("Refund or reversal");
    expect(guessKind("MONTHLY SERVICE CHARGE", -1500)).toBe("Bank fees");
    expect(guessKind("GEBE NV", -20000)).toBe("Rent and utilities");
    expect(guessKind("VISA CREDIT CARD PAYMENT", -257541)).toBe("Credit card payment");
  });
});

describe("summarize", () => {
  it("taxes only customer payments at 5%", () => {
    const s = summarize([line("ACME NV", 200000), line("TRANSFER FROM OWN ACC", 100000), line("SUPPLIER", -50000)]);
    expect(s).toMatchObject({ moneyInCents: 300000, moneyOutCents: 50000, totBaseCents: 200000, totCents: 10000 });
  });
});

describe("bankWarnings", () => {
  it("is quiet when everything adds up and all money in is taxed", () => {
    expect(bankWarnings(st({ money_in_cents: 300000 }), [line("ACME NV", 300000), line("SUPPLIER", -50000)])).toEqual([]);
  });
  it("flags money in that isn't taxed, totals that don't match, and lines to review", () => {
    const w = bankWarnings(st({ closing_balance_cents: 1 }), [line("ACME NV", 200000), line("TRANSFER FROM OWN ACC", 50000), line("ODD", -50000, "To review")]);
    expect(w.map((x) => x.kind)).toEqual(["review", "math", "math", "notcounted"]);
  });
});

describe("learning kinds", () => {
  it("uses the kind picked last time, but never To review", () => {
    const learned = learnKinds([
      { description: "DEPOSIT JOHN SMITH", kind: "Owner money or loan", amount_cents: 1000 },
      { description: "ODD SHOP", kind: "To review", amount_cents: -10 },
    ]);
    expect(pickKind("DEPOSIT JOHN SMITH", 5000, learned)).toBe("Owner money or loan");
    expect(pickKind("ODD SHOP", -10, learned)).toBe("Supplier or purchase");
    expect(pickKind("ACME", 10, {}, "Bank fees")).toBe(TOT_KIND);
  });
});

describe("crossCheck", () => {
  it("matches bank deposits to app payments by amount and lists what's left on each side", () => {
    const r = crossCheck(
      [line("ACME NV", 50000, TOT_KIND, "2026-11-03"), line("BETA LTD", 12500, TOT_KIND, "2026-11-09"), line("OWN ACC", 99900, "Transfer from own account")],
      [{ label: "Job #12 · Acme", paidOn: "2026-11-02", cents: 50000 }, { label: "Gamma · fee", paidOn: "2026-11-05", cents: 30000 }],
    );
    expect(r.matched.map((m) => m.app.label)).toEqual(["Job #12 · Acme"]);
    expect(r.bankOnly.map((l) => l.description)).toEqual(["BETA LTD"]);
    expect(r.appOnly.map((a) => a.label)).toEqual(["Gamma · fee"]);
    expect([r.bankCents, r.appCents]).toEqual([62500, 80000]);
  });
});
