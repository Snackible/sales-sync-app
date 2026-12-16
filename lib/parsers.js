import * as XLSX from "xlsx";
import Papa from "papaparse";

// Every parser returns normalized rows:
// { sourceSku, sourceSkuName, city, date, qty, mrp, salesValue }
//
// These run in the BROWSER (the file never reaches the server — Vercel caps
// request bodies at ~4.5MB and a real daily export can exceed that; only the
// small aggregated result is sent on). `data` is an ArrayBuffer.
//
// Platforms sometimes send the same report as .csv or as .xlsx, so every
// platform accepts both, and header names are matched ignoring case/spacing.

const MS_PER_DAY = 86400 * 1000;

function toText(data) {
  if (typeof data === "string") return data;
  return new TextDecoder("utf-8").decode(data);
}

const normKey = (k) => String(k || "").toLowerCase().replace(/[^a-z0-9]/g, "");

function makeGetter(rows) {
  const map = {};
  for (const k of Object.keys(rows[0] || {})) map[normKey(k)] = k;
  return (r, ...names) => {
    for (const n of names) {
      const key = map[normKey(n)];
      if (key !== undefined && r[key] !== undefined && r[key] !== null && r[key] !== "") return r[key];
    }
    return null;
  };
}

// "1,234", " 70 ", "₹70", 70 -> 70
function num(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (v === null || v === undefined) return 0;
  const n = Number(String(v).replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function ymd(y, m, d) {
  y = Number(y); m = Number(m); d = Number(d);
  if (!(y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function serialToISO(n) {
  // Excel serial -> ISO in pure UTC day-math. Rounded first because float
  // imprecision (e.g. 46232.99994) would otherwise land on the previous day.
  const d = new Date((Math.round(n) - 25569) * MS_PER_DAY);
  return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

// Accepts Excel serials, Date objects, and the string formats exports use:
// 2026-08-02, 2026-08-02 00:00:00, 02-08-2026, 02/08/2026, 2/8/2026,
// 02-Aug-2026, 2 August 2026. Day-first for dd/mm/yyyy (Indian exports).
// Anything unrecognised returns null so the row is flagged, never guessed.
export function toISODate(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return value > 20000 && value < 80000 ? serialToISO(value) : null;
  if (value instanceof Date) return ymd(value.getFullYear(), value.getMonth() + 1, value.getDate());
  const s = String(value).trim();
  let m;
  if (/^\d{5}(\.\d+)?$/.test(s)) return serialToISO(Number(s));
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/))) return ymd(m[1], m[2], m[3]);
  if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?!\d)/))) return ymd(m[3], m[2], m[1]);
  if ((m = s.match(/^(\d{1,2})[-\s/]+([A-Za-z]{3,9})[-\s,/]+(\d{4})/))) {
    const mon = MONTHS[m[2].slice(0, 3).toLowerCase()];
    return mon ? ymd(m[3], mon, m[1]) : null;
  }
  return null;
}

function isCsvName(filename) {
  return /\.(csv|tsv|txt)$/i.test(filename || "");
}

function readRows(data, filename, preferredSheet) {
  if (isCsvName(filename)) {
    const parsed = Papa.parse(toText(data), {
      header: true,
      skipEmptyLines: true,
      transformHeader: (h) => String(h).trim(),
    });
    return parsed.data;
  }
  const wb = XLSX.read(data, { type: "array", cellDates: false });
  const ws = (preferredSheet && wb.Sheets[preferredSheet]) || wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(ws, { defval: null });
}

function parseBlinkit(rows) {
  const get = makeGetter(rows);
  return rows
    .filter((r) => get(r, "item_id"))
    .map((r) => {
      // Blinkit's "mrp" column is already the row's total (unit price x
      // qty_sold for that city) — it scales exactly with qty_sold — and there
      // is no separate GMV column. Multiplying by qty again would inflate
      // every multi-unit row.
      const rowTotal = num(get(r, "mrp"));
      return {
        sourceSku: String(get(r, "item_id")),
        sourceSkuName: get(r, "item_name"),
        city: get(r, "city_name"),
        date: toISODate(get(r, "date")),
        qty: num(get(r, "qty_sold")),
        mrp: rowTotal,
        salesValue: rowTotal,
      };
    });
}

function parseZepto(rows) {
  const get = makeGetter(rows);
  return rows
    .filter((r) => get(r, "SKU Number"))
    .map((r) => ({
      sourceSku: String(get(r, "SKU Number")),
      sourceSkuName: get(r, "SKU Name"),
      city: get(r, "City"),
      date: toISODate(get(r, "Date")),
      qty: num(get(r, "Sales (Qty) - Units")),
      mrp: num(get(r, "MRP")),
      salesValue: num(get(r, "Gross Merchandise Value")),
    }));
}

function parseBigBasket(rows) {
  const get = makeGetter(rows);
  return rows
    .filter((r) => get(r, "source_sku_id"))
    .map((r) => {
      // "date_range" is normally a single day like "20260823 - 20260823". Only
      // trust it when start and end are the same day — a multi-day range would
      // otherwise dump a whole period's totals into one day's cell.
      const parts = String(get(r, "date_range") || "").split("-").map((s) => s.trim()).filter(Boolean);
      const [startDate, endDate = startDate] = parts;
      const validSingleDay = startDate && startDate === endDate && /^\d{8}$/.test(startDate);
      const iso = validSingleDay
        ? ymd(startDate.slice(0, 4), startDate.slice(4, 6), startDate.slice(6, 8))
        : null;
      return {
        sourceSku: String(get(r, "source_sku_id")),
        sourceSkuName: get(r, "sku_description"),
        city: get(r, "source_city_name"),
        date: iso,
        qty: num(get(r, "Total_quantity")),
        mrp: num(get(r, "Total_mrp")),
        // GMV is the MRP total (Total_mrp), not Total_sales.
        salesValue: num(get(r, "Total_mrp")),
      };
    });
}

function parseSwiggy(rows) {
  const get = makeGetter(rows);
  return rows
    .filter((r) => get(r, "ITEM_CODE"))
    .map((r) => ({
      sourceSku: String(get(r, "ITEM_CODE")),
      sourceSkuName: get(r, "PRODUCT_NAME"),
      city: get(r, "CITY"),
      date: toISODate(get(r, "ORDERED_DATE")),
      qty: num(get(r, "UNITS_SOLD")),
      mrp: num(get(r, "BASE_MRP")),
      salesValue: num(get(r, "GMV")),
    }));
}

const ACCEPTED = [".xlsx", ".xls", ".csv"];

export const PARSERS = {
  blinkit: { fn: parseBlinkit, ext: ACCEPTED },
  zepto: { fn: parseZepto, ext: ACCEPTED },
  bigbasket: { fn: parseBigBasket, ext: ACCEPTED },
  swiggy: { fn: parseSwiggy, ext: ACCEPTED, sheet: "Sales Report" },
};

export function parseFile(platform, filename, data) {
  const parser = PARSERS[platform];
  if (!parser) throw new Error(`Unknown platform: ${platform}`);
  const ext = "." + (filename.split(".").pop() || "").toLowerCase();
  if (!parser.ext.includes(ext)) {
    throw new Error(`${filename} is a ${ext} file. Please upload a .csv or .xlsx export.`);
  }
  const rows = readRows(data, filename, parser.sheet);
  if (rows.length === 0) return [];
  return parser.fn(rows);
}
