// Each year gets its own color in the month-by-month table, so years are easy to tell apart.
const YEAR_COLORS = [
  { edge: "border-indigo-500", head: "bg-indigo-100/70", row: "bg-indigo-50/40" },
  { edge: "border-amber-500", head: "bg-amber-100/70", row: "bg-amber-50/40" },
  { edge: "border-emerald-500", head: "bg-emerald-100/70", row: "bg-emerald-50/40" },
  { edge: "border-rose-500", head: "bg-rose-100/70", row: "bg-rose-50/40" },
];
export const yearColor = (year: string) => YEAR_COLORS[Number(year) % YEAR_COLORS.length];
export function yearsOf<T extends { statement_month: string }>(statements: T[]): [string, T[]][] {
  const byYear = new Map<string, T[]>();
  for (const s of statements) {
    const y = s.statement_month.slice(0, 4);
    byYear.set(y, [...(byYear.get(y) ?? []), s]);
  }
  return [...byYear.entries()];
}

