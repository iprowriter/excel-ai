/**
 * Builds public/sample-sales-2025-2026.xlsx, the demo workbook the app opens on first load.
 * Run: cd backend && npm run make:demo
 *
 * The data is fictional and deterministic (seeded). It is shaped to exercise every feature:
 * - title rows and a merged banner above the header, a totals row at the bottom
 * - real Excel date cells (Jan 2025 – Nov 2026), seasonality, growth, a product launch mid-series
 * - derived columns: Revenue = Units Sold × Unit Price, Net Profit = Revenue − COGS − Marketing Spend
 * - Profit Margin stored as text ("23.4%"), with a few stale values that don't match the formula
 * - Unit Price stored as currency text ("€129.00")
 * - Region ↔ Regional Manager one-to-one (can't separate their effects), Product → Category
 * - Customer Rating with ~9% blanks, a constant Currency column, one data-entry outlier
 * - a second sheet (Marketing) for sheet switching and correlations
 */
import path from "node:path";
import XLSX from "xlsx";

const OUT = path.resolve(__dirname, "../../public/sample-sales-2025-2026.xlsx");

// mulberry32: tiny seeded PRNG so the file is reproducible.
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(2026);
const jitter = (spread: number) => 1 + (rand() * 2 - 1) * spread;

/** Excel serial date for the first of a month. Written as a number + date format, so no timezone is involved. */
const serial = (year: number, month: number) => (Date.UTC(year, month, 1) - Date.UTC(1899, 11, 30)) / 86_400_000;
const dateCell = (year: number, month: number) => ({ t: "n", v: serial(year, month), z: "mmm yyyy" });
const num = (v: number, z = "#,##0") => ({ t: "n", v, z });

const months: { year: number; month: number; index: number }[] = [];
for (let i = 0; i < 23; i++) months.push({ year: 2025 + Math.floor(i / 12), month: i % 12, index: i });

const regions = [
  { name: "North", manager: "A. Novak", weight: 1.0, growth: 0.12 },
  { name: "South", manager: "L. Moreau", weight: 0.85, growth: 0.08 },
  { name: "East", manager: "K. Tanaka", weight: 0.7, growth: -0.06 },
  { name: "West", manager: "R. Silva", weight: 1.15, growth: 0.3 },
];

// season[m]: demand multiplier by calendar month (0 = Jan).
const summer = [0.55, 0.6, 0.8, 1.0, 1.2, 1.5, 1.7, 1.6, 1.1, 0.8, 0.9, 1.0];
const winter = [1.5, 1.3, 1.0, 0.7, 0.5, 0.4, 0.35, 0.45, 0.8, 1.1, 1.5, 1.7];
const flat = [0.9, 0.85, 0.95, 1.0, 1.05, 1.15, 1.2, 1.15, 1.0, 0.95, 1.05, 1.2];

const products = [
  { name: "Trail Backpack", category: "Bags", units: 140, price: () => 129, cogs: () => 0.52, season: summer },
  // Summit Tent: discounted from Jun 2026 while a supplier raised costs, so its margin is squeezed.
  { name: "Summit Tent", category: "Camping", units: 45, price: (i: number) => (i >= 17 ? 319 : 349), cogs: (i: number) => (i >= 12 ? 0.66 : 0.58), season: summer },
  // Alpine Jacket: price rise in Mar 2026.
  { name: "Alpine Jacket", category: "Apparel", units: 80, price: (i: number) => (i >= 14 ? 239 : 219), cogs: () => 0.47, season: winter },
  { name: "Hydro Bottle", category: "Accessories", units: 420, price: () => 29, cogs: () => 0.44, season: flat },
  // Solar Lantern launches in Apr 2025 and ramps up.
  { name: "Solar Lantern", category: "Camping", units: 110, price: () => 59, cogs: () => 0.55, season: summer, launch: 3 },
];

const HEADERS = [
  "Month",
  "Region",
  "Regional Manager",
  "Product",
  "Category",
  "Units Sold",
  "Unit Price",
  "Revenue",
  "COGS",
  "Marketing Spend",
  "Net Profit",
  "Profit Margin",
  "Customer Rating",
  "Currency",
];

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const rows: unknown[][] = [];
const totals = { units: 0, revenue: 0, cogs: 0, marketing: 0, profit: 0 };
let stale = 0;

for (const m of months) {
  for (const r of regions) {
    for (const p of products) {
      if (p.launch !== undefined && m.index < p.launch) continue;
      const ramp = p.launch !== undefined ? Math.min(1, 0.35 + (m.index - p.launch) * 0.12) : 1;
      const trend = 1 + r.growth * (m.index / 12);
      const blackFriday = m.month === 10 ? 1.35 : 1;
      let units = Math.max(1, Math.round(p.units * r.weight * p.season[m.month] * trend * ramp * blackFriday * jitter(0.12)));
      // One data-entry error: an extra zero on Hydro Bottle units in the South, Feb 2026.
      if (p.name === "Hydro Bottle" && r.name === "South" && m.year === 2026 && m.month === 1) units *= 10;

      const price = p.price(m.index);
      const revenue = units * price;
      const cogs = Math.round(revenue * p.cogs(m.index) * jitter(0.03));
      const marketing = Math.round(revenue * 0.15 * jitter(0.25));
      const profit = revenue - cogs - marketing;

      // Profit Margin is typed in, as text. A few values are stale: copied from the previous month.
      let margin = pct(profit / revenue);
      const isStale = (m.index * 7 + r.weight * 10 + p.units) % 61 === 0 && stale < 6;
      if (isStale) {
        margin = pct(profit / revenue + 0.04);
        stale++;
      }

      const rating = rand() < 0.09 ? null : num(Math.round((3.6 + rand() * 1.3 - (p.name === "Summit Tent" && m.index >= 17 ? 0.5 : 0)) * 10) / 10, "0.0");

      rows.push([
        dateCell(m.year, m.month),
        r.name,
        r.manager,
        p.name,
        p.category,
        num(units),
        `€${price.toFixed(2)}`,
        num(revenue),
        num(cogs),
        num(marketing),
        num(profit),
        margin,
        rating,
        "EUR",
      ]);
      totals.units += units;
      totals.revenue += revenue;
      totals.cogs += cogs;
      totals.marketing += marketing;
      totals.profit += profit;
    }
  }
}

const sales: unknown[][] = [
  ["Lumen Outdoor Co. · Monthly sales by product and region"],
  ["Fictional demo data · ERP export Jan 2025 – Nov 2026 · amounts in EUR"],
  [],
  HEADERS,
  ...rows,
  ["Total", null, null, null, null, num(totals.units), null, num(totals.revenue), num(totals.cogs), num(totals.marketing), num(totals.profit), pct(totals.profit / totals.revenue), null, null],
];

// Marketing: spend by channel. Clicks follow spend; conversions follow clicks with channel-specific rates.
const channels = [
  { name: "Search", spend: 9000, cpc: 0.9, cvr: 0.035 },
  { name: "Social", spend: 7000, cpc: 0.55, cvr: 0.012 },
  { name: "Email", spend: 1500, cpc: 0.12, cvr: 0.05 },
  { name: "Affiliates", spend: 3500, cpc: 0.7, cvr: 0.028 },
];
const marketing: unknown[][] = [["Month", "Channel", "Spend", "Clicks", "Conversions", "Revenue Attributed", "Cost per Conversion"]];
for (const m of months) {
  for (const c of channels) {
    const spend = Math.round(c.spend * summer[m.month] ** 0.6 * (1 + m.index * 0.015) * jitter(0.15));
    const clicks = Math.round((spend / c.cpc) * jitter(0.1));
    const conversions = Math.max(1, Math.round(clicks * c.cvr * jitter(0.15)));
    const attributed = Math.round(conversions * 118 * jitter(0.1));
    marketing.push([dateCell(m.year, m.month), c.name, num(spend), num(clicks), num(conversions), num(attributed), num(Math.round((spend / conversions) * 100) / 100, "#,##0.00")]);
  }
}

const wb = XLSX.utils.book_new();
const ws = XLSX.utils.aoa_to_sheet(sales);
ws["!merges"] = [
  { s: { r: 0, c: 0 }, e: { r: 0, c: HEADERS.length - 1 } },
  { s: { r: 1, c: 0 }, e: { r: 1, c: HEADERS.length - 1 } },
];
ws["!cols"] = HEADERS.map((h) => ({ wch: Math.max(10, h.length + 2) }));
XLSX.utils.book_append_sheet(wb, ws, "Sales");
const wm = XLSX.utils.aoa_to_sheet(marketing);
wm["!cols"] = (marketing[0] as string[]).map((h) => ({ wch: Math.max(10, h.length + 2) }));
XLSX.utils.book_append_sheet(wb, wm, "Marketing");

XLSX.writeFile(wb, OUT, { compression: true });
console.log(`Wrote ${OUT}: ${rows.length} sales rows (${stale} stale margins), ${marketing.length - 1} marketing rows.`);
