import type { Cell, Kpi, NumberFormat } from "../types";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const twoDp = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

/** Formats a value for display. Percent values are fractions (0.254 → "25.4%"). */
export function formatValue(value: Cell | undefined, format: NumberFormat = "number"): string {
  if (value === null || value === undefined) return "–";
  if (typeof value === "string") return value;
  if (!Number.isFinite(value)) return "–";
  if (format === "percent") return `${(value * 100).toFixed(1)}%`;
  return Math.abs(value) >= 100 ? integer.format(value) : twoDp.format(value);
}

/** Short axis labels: 254,860 → "254.9K", 0.29 → "29%". */
export function formatAxis(value: number, format: NumberFormat = "number"): string {
  if (format === "percent") return `${Math.round(value * 100)}%`;
  return Math.abs(value) >= 1000 ? compact.format(value) : twoDp.format(value);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2025-01→2026-11" → "Jan 2025 → Nov 2026". Models often quote periods as ISO keys from tool results. */
export function readablePeriod(period: string): string {
  return period
    .replace(/\b(\d{4})-(\d{2})(?:-\d{2})?\b/g, (m, y: string, mo: string) => (Number(mo) >= 1 && Number(mo) <= 12 ? `${MONTHS[Number(mo) - 1]} ${y}` : m))
    .replace(/\s*→\s*/g, " → ");
}

export function formatChange(change: NonNullable<Kpi["change"]>): { text: string; direction: "up" | "down" | "flat" } {
  const direction = change.value > 0 ? "up" : change.value < 0 ? "down" : "flat";
  const arrow = direction === "up" ? "▲" : direction === "down" ? "▼" : "■";
  const unit = change.unit === "pts" ? " pts" : change.unit;
  const amount = `${twoDp.format(Math.abs(change.value))}${unit}`;
  return { text: `${arrow} ${amount}${change.period ? ` ${readablePeriod(change.period)}` : ""}`, direction };
}

export function pluralize(n: number, word: string): string {
  return `${integer.format(n)} ${word}${n === 1 ? "" : "s"}`;
}
