import type { ColumnProfile, DerivedColumn, Issue, TypedRow } from "../types";

const MISSING_SHARE = 0.05;
const MAX_DERIVED_INPUTS = 15;
const MIN_ROWS_FOR_RELATIONS = 5;
const EXACT_TOL = 1e-9;
const LOOSE_TOL = 0.01;
/** Share of rows that may break a formula outright and still have it detected (floored: 0 below 50 rows). */
const MAX_BROKEN_SHARE = 0.02;

type Combine = (vals: number[]) => number | null;

interface Form {
  arity: 2 | 3;
  /** Whether input order matters (B − C vs C − B). */
  ordered: boolean;
  loose: boolean;
  combine: Combine;
  formula: (names: string[]) => string;
}

const FORMS: Form[] = [
  { arity: 2, ordered: false, loose: true, combine: ([b, c]) => b * c, formula: ([b, c]) => `${b} × ${c}` },
  { arity: 2, ordered: true, loose: true, combine: ([b, c]) => (c === 0 ? null : b / c), formula: ([b, c]) => `${b} ÷ ${c}` },
  { arity: 2, ordered: true, loose: false, combine: ([b, c]) => b - c, formula: ([b, c]) => `${b} − ${c}` },
  { arity: 2, ordered: false, loose: false, combine: ([b, c]) => b + c, formula: ([b, c]) => `${b} + ${c}` },
  { arity: 3, ordered: false, loose: false, combine: ([b, c, d]) => b - c - d, formula: ([b, c, d]) => `${b} − ${c} − ${d}` },
];

function decimals(n: number): number {
  const s = String(Number(n.toPrecision(15)));
  if (s.includes("e")) return 10;
  const dot = s.indexOf(".");
  return dot === -1 ? 0 : s.length - dot - 1;
}

function roundTo(n: number, d: number): number {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

function truncTo(n: number, d: number): number {
  const f = 10 ** d;
  return Math.trunc(n * f) / f;
}

/** Input combinations for a form: [B, C] or [B, C, D] index tuples, excluding the target. */
function* combinations(n: number, target: number, form: Form): Generator<number[]> {
  for (let b = 0; b < n; b++) {
    if (b === target) continue;
    for (let c = form.ordered ? 0 : b + 1; c < n; c++) {
      if (c === target || c === b) continue;
      if (form.arity === 2) {
        yield [b, c];
        continue;
      }
      for (let d = c + 1; d < n; d++) {
        if (d === target || d === b) continue;
        yield [b, c, d];
      }
    }
  }
}

interface Relation {
  target: string;
  inputs: string[];
  formula: string;
  exact: boolean;
  /** Indices into `rows` where the stored value disagrees with the rounded formula. */
  mismatches: number[];
  /** The subset of mismatches that are far off (beyond rounding): typos, stale values, overrides. */
  broken: number[];
  decimals: number;
  truncated: boolean;
  checked: number;
}

/**
 * Finds numeric columns that are formulas of others (Revenue = Units × Price), checking exact matches
 * first, then products and ratios within 1% (stored values that were rounded or truncated).
 * Up to 2% of rows may break the formula outright (none below 50 rows): those are what a user most
 * needs to see, so they're reported instead of hiding the relation. Works right to left, because derived columns usually sit to the right of their inputs.
 */
export function findDerivedColumns(numericCols: string[], table: TypedRow[]): Relation[] {
  const cols = numericCols.slice(0, MAX_DERIVED_INPUTS).filter((c) => {
    const vals = table.map((r) => r[c]).filter((v): v is number => typeof v === "number");
    return new Set(vals).size > 1;
  });
  const vectors = cols.map((c) => table.map((r) => (typeof r[c] === "number" ? (r[c] as number) : null)));
  const found: Relation[] = [];
  const coveredSets: Set<string>[] = [];

  // Decimal places per column, not per value: in a column of "23.4%"-style values, "50.0%" is 0.5 but still has 3.
  const places = vectors.map((v) => Math.min(10, v.reduce<number>((m, x) => (x === null ? m : Math.max(m, decimals(x))), 0)));

  const covered = (names: string[]) => coveredSets.some((s) => names.every((n) => s.has(n)));

  const test = (t: number, idx: number[], form: Form, tol: number) => {
    const rows: number[] = [];
    const broken: number[] = [];
    const maxBroken = Math.floor(table.length * MAX_BROKEN_SHARE);
    for (let i = 0; i < table.length; i++) {
      const a = vectors[t][i];
      const ins = idx.map((k) => vectors[k][i]);
      if (a === null || ins.some((v) => v === null)) continue;
      const f = form.combine(ins as number[]);
      if (f === null) return null;
      rows.push(i);
      // Stored values may be rounded or truncated to their decimals: the loose pass allows one unit in the last place.
      const d = places[t];
      const allowed = tol === EXACT_TOL ? EXACT_TOL * Math.max(1, Math.abs(a)) : Math.max(LOOSE_TOL * Math.abs(f), d >= 1 ? 10 ** -d : 0);
      if (Math.abs(a - f) > allowed) {
        broken.push(i);
        if (broken.length > maxBroken) return null;
      }
    }
    // Most rows must agree, or a couple of coincidences could pass as a formula.
    return rows.length - broken.length >= MIN_ROWS_FOR_RELATIONS ? { rows, broken } : null;
  };

  for (let t = cols.length - 1; t >= 0; t--) {
    let match: { idx: number[]; form: Form; rows: number[]; broken: number[]; exact: boolean } | null = null;
    for (const pass of ["exact", "loose"] as const) {
      for (const form of FORMS) {
        if (pass === "loose" && !form.loose) continue;
        for (const idx of combinations(cols.length, t, form)) {
          // A relation among columns already explained (Units = Revenue ÷ Price) adds nothing.
          if (covered([cols[t], ...idx.map((k) => cols[k])])) continue;
          const hit = test(t, idx, form, pass === "exact" ? EXACT_TOL : LOOSE_TOL);
          if (hit) {
            match = { idx, form, ...hit, exact: pass === "exact" };
            break;
          }
        }
        if (match) break;
      }
      if (match) break;
    }
    if (!match) continue;

    coveredSets.push(new Set([cols[t], ...match.idx.map((k) => cols[k])]));

    let mismatches: number[] = match.broken;
    let d = 0;
    let truncated = false;
    if (!match.exact) {
      d = places[t];
      const expected = (i: number) => match!.form.combine(match!.idx.map((k) => vectors[k][i] as number)) as number;
      mismatches = match.rows.filter((i) => Math.abs((vectors[t][i] as number) - roundTo(expected(i), d)) > 1e-9);
      truncated =
        mismatches.length > 0 &&
        match.rows.every((i) => Math.abs((vectors[t][i] as number) - truncTo(expected(i), d)) <= 1e-9);
    }

    found.push({
      target: cols[t],
      inputs: match.idx.map((k) => cols[k]),
      formula: match.form.formula(match.idx.map((k) => cols[k])),
      exact: match.exact,
      mismatches,
      broken: match.broken,
      decimals: d,
      truncated,
      checked: match.rows.length,
    });
  }
  return found.reverse();
}

/** Pairs of categorical columns where one determines the other (City → Country). */
export function findDependencies(cats: string[], summary: Record<string, ColumnProfile>, table: TypedRow[]): Issue[] {
  const issues: Issue[] = [];
  const mapping = (a: string, b: string) => {
    const m = new Map<string, Set<string>>();
    for (const r of table) {
      const va = r[a];
      const vb = r[b];
      if (va === null || vb === null) continue;
      const key = String(va);
      if (!m.has(key)) m.set(key, new Set());
      m.get(key)!.add(String(vb));
    }
    return m;
  };
  const determines = (m: Map<string, Set<string>>) => [...m.values()].every((s) => s.size === 1);
  const unique = (c: string) => {
    const p = summary[c];
    return p.kind === "categorical" ? p.uniqueCount : 0;
  };

  for (let i = 0; i < cats.length; i++) {
    for (let j = i + 1; j < cats.length; j++) {
      const [a, b] = [cats[i], cats[j]];
      const ua = unique(a);
      const ub = unique(b);
      if (ua < 2 || ub < 2) continue;
      const ab = mapping(a, b);
      const ba = mapping(b, a);
      const aToB = determines(ab) && ua <= table.length / 2;
      const bToA = determines(ba) && ub <= table.length / 2;
      if (aToB && bToA) {
        const pairs = [...ab.entries()].slice(0, 3).map(([k, v]) => `${k} → ${[...v][0]}`);
        issues.push({
          kind: "dependency",
          severity: "watch",
          columns: [a, b],
          message: `${a} and ${b} match one-to-one (${pairs.join(", ")}${ab.size > 3 ? ", …" : ""}), so their effects can't be separated.`,
        });
      } else if (aToB && ua > ub) {
        issues.push({ kind: "dependency", severity: "info", columns: [a, b], message: `Each ${a} has exactly one ${b}.` });
      } else if (bToA && ub > ua) {
        issues.push({ kind: "dependency", severity: "info", columns: [b, a], message: `Each ${b} has exactly one ${a}.` });
      }
    }
  }
  return issues;
}

const fmtRows = (rows: number[]) => (rows.length > 6 ? `${rows.slice(0, 6).join(", ")}, …` : rows.join(", "));

export function findQualityIssues(
  columns: string[],
  summary: Record<string, ColumnProfile>,
  table: TypedRow[],
  rowNumbers: number[]
): { issues: Issue[]; derived: DerivedColumn[] } {
  const issues: Issue[] = [];
  const total = table.length;

  for (const col of columns) {
    const p = summary[col];
    if (p.kind === "numeric" && p.coercedFromText) {
      issues.push({
        kind: "text-numbers",
        severity: "info",
        columns: [col],
        message: `${col} holds numbers stored as text. They were converted for the analysis.`,
      });
    }
    if (total > 0 && p.missing / total > MISSING_SHARE) {
      const rows = table.map((r, i) => (r[col] === null ? rowNumbers[i] : -1)).filter((n) => n > 0);
      issues.push({
        kind: "missing",
        severity: "watch",
        columns: [col],
        message: `${col} is empty in ${p.missing} of ${total} rows (${Math.round((p.missing / total) * 100)}%).`,
        rows: rows.slice(0, 50),
      });
    }
    const distinct = p.kind === "numeric" ? new Set(table.map((r) => r[col]).filter((v) => v !== null)).size : "uniqueCount" in p ? p.uniqueCount : 0;
    if (p.count > 1 && distinct === 1) {
      const value = table.find((r) => r[col] !== null)?.[col];
      issues.push({
        kind: "constant",
        severity: "info",
        columns: [col],
        message: `${col} has the same value (${value}) in every row.`,
      });
    }
  }

  const cats = columns.filter((c) => summary[c].kind === "categorical");
  issues.push(...findDependencies(cats, summary, table));

  const numeric = columns.filter((c) => summary[c].kind === "numeric");
  const derived: DerivedColumn[] = [];
  if (total >= MIN_ROWS_FOR_RELATIONS) {
    for (const rel of findDerivedColumns(numeric, table)) {
      derived.push({ column: rel.target, formula: rel.formula, inputs: rel.inputs, exact: rel.exact });
      if (rel.broken.length > 0) {
        const rows = rel.broken.map((i) => rowNumbers[i]);
        issues.push({
          kind: "derived-mismatch",
          severity: "watch",
          columns: [rel.target, ...rel.inputs],
          message: `${rel.target} is ${rel.formula}, but ${rel.broken.length} of ${rel.checked} values don't follow it (rows ${fmtRows(rows)}). They may be typos or stale values.`,
          rows,
        });
      } else if (rel.mismatches.length > 0) {
        const rows = rel.mismatches.map((i) => rowNumbers[i]);
        const how = rel.truncated ? "are truncated instead of rounded" : "don't match the formula rounded";
        issues.push({
          kind: "derived-mismatch",
          severity: "info",
          columns: [rel.target, ...rel.inputs],
          message: `${rel.target} is ${rel.formula}, but ${rel.mismatches.length} of ${rel.checked} values ${how} to ${rel.decimals} decimals (rows ${fmtRows(rows)}).`,
          rows,
        });
      }
    }
  }

  return { issues, derived };
}
