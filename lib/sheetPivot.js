import { stringSimilarity } from "string-similarity-js";
import { getSheetsClient } from "./sheets";
import { aggregate } from "./aggregate";

// The real master sheets are monthly "calendar" report tabs: TAGS / PRODUCT NAME /
// Est. Total Revenue / Average units sold / MTD.. / MTD.., then a repeating
// (Unit Sold, GMV, Promo) triplet per day of the month. Subtotal/category rows
// (e.g. "Ragi Chips", "Total") and the MTD/Revenue/Average columns are all
// formulas that sum the daily cells — we only ever write the two raw daily
// numbers (units, GMV) for a matched product row; everything else recomputes
// itself. Layout (column offsets, whether a Promo column even exists that
// month) drifts between tabs, so everything below is detected live off each
// tab's own header row rather than assumed from a fixed template.

// Words that appear across nearly every SKU or are pure marketing copy; they
// carry no information about *which* product it is, so they're ignored when
// comparing names.
const STOPWORDS = new Set([
  "snackible", "dipsters", "biscuit", "biscuits", "sticks", "stick", "dip", "dips",
  "with", "no", "refined", "sugar", "rich", "creamy", "deliciously", "crunchy",
  "chips", "chip", "ragi", "jowar", "puffs", "puff", "quinoa", "made", "high", "fibre",
  "fiber", "healthy", "snack", "zipper", "pouch", "palm", "oil", "millet", "millets",
  "the", "a", "and", "or", "new", "ref", "gram", "grams", "-", "|", "g", "+", "in",
  "roasted", "baked", "source", "of", "supergrains", "supergrain", "msg", "per",
  "serve", "dietary", "pack", "piece", "pieces",
]);

// Spelling variants that show up between the platform exports and the sheets.
const CANON = {
  piri: "peri",
  jalepeno: "jalapeno",
  "jalapeño": "jalapeno",
  khakhra: "khakra",
  khakkra: "khakra",
  barbeque: "bbq",
  barbecue: "bbq",
  herbs: "herb",
  creme: "cream",
  chocolatey: "chocolate",
  chocolaty: "chocolate",
  chilli: "chili",
};

function significantTokens(str) {
  return new Set(
    (str || "")
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/[()|/,.\-+]/g, " ")
      .split(/\s+/)
      .filter((w) => w && !STOPWORDS.has(w) && !/^\d+(\.\d+)?%?$/.test(w))
      .map((w) => CANON[w] || w)
  );
}

function normName(s) {
  return String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function isSubset(a, b) {
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

// Fallback only: symmetric token overlap blended with character similarity.
function blendedScore(a, b) {
  const ta = significantTokens(a);
  const tb = significantTokens(b);
  const inter = [...ta].filter((w) => tb.has(w)).length;
  const union = new Set([...ta, ...tb]).size;
  const jaccard = union === 0 ? 0 : inter / union;
  const charScore = stringSimilarity(a || "", b || "");
  return jaccard === 0 ? Math.min(charScore, 0.4) : 0.5 * charScore + 0.5 * jaccard;
}

const FALLBACK_THRESHOLD = 0.6;
const MIN_SUBSET_RATIO = 0.5;
const TIE_MARGIN = 0.02;

// Picks the sheet row for a source product name, strictest rule first:
//  0. identical name (ignoring case/spacing)
//  1. identical set of distinguishing words
//  2. one side's distinguishing words fully contained in the other's, as
//     long as it covers at least half of them (stops "Peri Peri" quietly
//     landing on a "Peri Peri + Cheesy Jalapeno Dip" row)
//  3. blended fuzzy score above a high bar
// If the best candidates tie, it refuses to guess and reports ambiguity —
// a flagged row is better than sales landing on the wrong product.
function bestMatch(sourceSkuName, productRows) {
  const src = significantTokens(sourceSkuName);
  const srcNorm = normName(sourceSkuName);

  const ranked = productRows.map((row) => {
    const toks = significantTokens(row.name);
    const char = stringSimilarity(srcNorm, normName(row.name));
    let tier = 99;
    if (normName(row.name) === srcNorm) tier = 0;
    else if (src.size > 0 && toks.size > 0 && src.size === toks.size && isSubset(src, toks)) tier = 1;
    else if (src.size > 0 && toks.size > 0) {
      const small = Math.min(src.size, toks.size);
      const large = Math.max(src.size, toks.size);
      if ((isSubset(toks, src) || isSubset(src, toks)) && small / large >= MIN_SUBSET_RATIO) tier = 2;
    }
    if (tier === 99) {
      const b = blendedScore(sourceSkuName, row.name);
      if (b >= FALLBACK_THRESHOLD) tier = 3;
    }
    return { row, tier, char, toks };
  }).filter((c) => c.tier < 99);

  if (ranked.length === 0) return null;

  ranked.sort((a, b) => a.tier - b.tier || b.char - a.char);
  const top = ranked[0];
  const sameTier = ranked.filter((c) => c.tier === top.tier);

  if (sameTier.length > 1) {
    const second = sameTier[1];
    const tied = top.tier === 0 ? true : Math.abs(top.char - second.char) < TIE_MARGIN;
    if (tied) {
      return { ambiguous: true, candidates: sameTier.slice(0, 3).map((c) => c.row.name) };
    }
  }

  const floor = [1, 0.95, 0.85, 0.7][top.tier];
  return { row: top.row, score: Math.max(floor, top.tier === 3 ? blendedScore(sourceSkuName, top.row.name) : 0), tier: top.tier };
}


function parseSheetDate(cell) {
  const m = /^(\d{2})\/(\d{2})\/(\d{2})$/.exec(String(cell || "").trim());
  if (!m) return null;
  const [, dd, mm, yy] = m;
  return `20${yy}-${mm}-${dd}`;
}

const NON_DATA_TABS = new Set(["Raw Daily Data", "SKU Mappings", "Overall"]);
// Only tabs named like a month ("Sept'26", "Oct'26", "May' 26") are candidates —
// the sheets also contain unrelated tabs (Ads Key, GTSA, sales shortcut…).
const MONTH_NAME = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i;

// Builds a { "YYYY-MM": tabTitle } map for the whole spreadsheet in exactly
// two API calls total (one metadata call, one batchGet covering every
// candidate tab's date cell) instead of one call per tab per lookup — a
// multi-month upload used to re-fetch the tab list and re-scan tabs from
// scratch for every distinct month it touched.
async function loadMonthTabIndex(sheets, spreadsheetId) {
  const meta = await sheets.spreadsheets.get({ spreadsheetId });
  const titles = meta.data.sheets
    .map((s) => s.properties.title)
    .filter((t) => !NON_DATA_TABS.has(t) && MONTH_NAME.test(t));

  if (titles.length === 0) return new Map();

  const res = await sheets.spreadsheets.values.batchGet({
    spreadsheetId,
    ranges: titles.map((t) => `'${t}'!A1:D2`),
  });

  const index = new Map();
  (res.data.valueRanges || []).forEach((vr, i) => {
    const title = titles[i];
    for (const row of vr.values || []) {
      for (const cell of row) {
        const iso = parseSheetDate(cell);
        if (iso) {
          const month = iso.slice(0, 7);
          if (!index.has(month)) index.set(month, title);
        }
      }
    }
  });
  return index;
}

// Reads a whole tab and derives: which row/column holds "PRODUCT NAME",
// the (unitCol, gmvCol) pair for each day-of-month (in left-to-right order
// of appearance — robust to a Promo column being present or absent that
// month), and every leaf product row (every real SKU row starts with
// "Snackible"; category subtotal rows like "Ragi Chips" and the grand
// "Total" row don't, so they're naturally excluded).
// Newer products whose sheet rows were added without the "Snackible" prefix.
const NEW_PRODUCT_ROW = /^(jowar bhakarwadi|masala mania beetroot chips|bombay masala veggie chips)\b/i;

async function readTabStructure(sheets, spreadsheetId, title) {
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `'${title}'`,
  });
  const values = res.data.values || [];

  let headerRowIndex = -1;
  let productNameCol = -1;
  for (let r = 0; r < Math.min(values.length, 10); r++) {
    const row = values[r] || [];
    for (let c = 0; c < row.length; c++) {
      const cell = String(row[c] || "").trim().toLowerCase();
      if (cell === "product name" || cell === "product names") {
        headerRowIndex = r;
        productNameCol = c;
        break;
      }
    }
    if (headerRowIndex >= 0) break;
  }
  if (headerRowIndex < 0) {
    throw new Error(`Could not find a "PRODUCT NAME" header in tab "${title}"`);
  }

  const headerRow = values[headerRowIndex] || [];
  const dayColumns = [];
  let day = 0;
  for (let c = productNameCol + 1; c < headerRow.length; c++) {
    const cell = String(headerRow[c] || "").trim().toLowerCase();
    if (cell === "unit sold" || cell === "unit") {
      day += 1;
      let gmvCol = -1;
      for (let k = c + 1; k < Math.min(c + 4, headerRow.length); k++) {
        if (String(headerRow[k] || "").trim().toLowerCase() === "gmv") {
          gmvCol = k;
          break;
        }
      }
      if (gmvCol >= 0) dayColumns.push({ day, unitCol: c, gmvCol });
    }
  }

  const productRows = [];
  for (let r = headerRowIndex + 1; r < values.length; r++) {
    const name = String((values[r] || [])[productNameCol] || "").trim();
    if (name.toLowerCase().startsWith("snackible") || NEW_PRODUCT_ROW.test(name)) {
      productRows.push({ rowIndex: r, name });
    }
  }

  return { headerRowIndex, productNameCol, dayColumns, productRows, values };
}

// A cell counts as "already filled" when it holds a non-zero number (or any
// non-numeric text). Blank and 0 are how unfilled days look in these sheets.
function cellHasData(v) {
  if (v === undefined || v === null) return false;
  const s = String(v).trim();
  if (s === '') return false;
  const n = Number(s.replace(/,/g, ''));
  return Number.isNaN(n) ? true : n !== 0;
}

function colToA1(col) {
  let s = "";
  let n = col + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

// Dry-run: for each (date, SKU) group, report which tab/row/day it will land
// on, or why it can't be placed. Never writes anything. `input` can be either
// already-aggregated groups (the normal path — aggregation happens in the
// browser right after parsing, before the much smaller result is sent here)
// or raw normalized rows, which get aggregated the same way as a fallback.
export async function planPivotWrite(platform, spreadsheetId, input) {
  const sheets = await getSheetsClient();
  const isPreAggregated = input.length > 0 && !("city" in input[0]);
  const groups = isPreAggregated ? input : aggregate(input);

  const monthTabIndex = await loadMonthTabIndex(sheets, spreadsheetId);
  const structureCache = new Map();
  const plan = [];

  for (const g of groups) {
    const month = g.date.slice(0, 7);
    const tabTitle = monthTabIndex.get(month) || null;

    if (tabTitle && !structureCache.has(tabTitle)) {
      structureCache.set(tabTitle, await readTabStructure(sheets, spreadsheetId, tabTitle));
    }
    const structure = tabTitle ? structureCache.get(tabTitle) : null;

    if (!tabTitle) {
      plan.push({ ...g, ok: false, reason: `No monthly tab found for ${month}` });
      continue;
    }

    const day = Number(g.date.slice(8, 10));
    const dayCol = structure.dayColumns.find((d) => d.day === day);
    if (!dayCol) {
      plan.push({ ...g, ok: false, reason: `Tab "${tabTitle}" has no column for day ${day}`, tab: tabTitle });
      continue;
    }

    const match = bestMatch(g.sourceSkuName, structure.productRows);
    if (!match) {
      plan.push({ ...g, ok: false, reason: "No matching product row found in sheet", tab: tabTitle });
      continue;
    }
    if (match.ambiguous) {
      plan.push({
        ...g,
        ok: false,
        reason: `Ambiguous — could be any of: ${match.candidates.join(" / ")}`,
        tab: tabTitle,
      });
      continue;
    }

    const sheetRow = structure.values[match.row.rowIndex] || [];
    const existingQty = sheetRow[dayCol.unitCol] ?? '';
    const existingGmv = sheetRow[dayCol.gmvCol] ?? '';
    plan.push({
      ...g,
      ok: true,
      existingQty,
      existingGmv,
      alreadyFilled: cellHasData(existingQty) || cellHasData(existingGmv),
      tab: tabTitle,
      matchedProductName: match.row.name,
      matchScore: match.score,
      cellRef: `'${tabTitle}'!${colToA1(dayCol.unitCol)}${match.row.rowIndex + 1}`,
    });
  }

  return mergeSameCell(plan);
}

// Different export names can point at the same sheet row (e.g. a product that
// was renamed, or two listings of one item). The sheet has one cell per
// product per day, so those are added together rather than the last one
// silently overwriting the others.
function mergeSameCell(plan) {
  const byCell = new Map();
  const out = [];
  for (const p of plan) {
    if (!p.ok) { out.push(p); continue; }
    const existing = byCell.get(p.cellRef);
    if (!existing) {
      const copy = { ...p, sourceNames: [p.sourceSkuName] };
      byCell.set(p.cellRef, copy);
      out.push(copy);
    } else {
      existing.qty += p.qty;
      existing.salesValue += p.salesValue;
      existing.sourceNames.push(p.sourceSkuName);
      existing.sourceSkuName = existing.sourceNames.join("  +  ");
      existing.matchScore = Math.min(existing.matchScore, p.matchScore);
    }
  }
  return out;
}

// Writes the (unit, GMV) pairs for a set of already-matched plan entries
// (as produced by planPivotWrite / returned from the preview step). Re-reads
// each tab's live structure right before writing rather than trusting the
// coordinates computed earlier, so nothing stale gets written if the sheet
// changed in between.
export async function writeMatchedRows(spreadsheetId, matchedEntries, { confirmOverwrite = false } = {}) {
  const sheets = await getSheetsClient();
  const structureCache = new Map();
  const data = [];
  const failed = [];
  const filledByDate = new Map();

  for (const p of matchedEntries) {
    if (!structureCache.has(p.tab)) {
      structureCache.set(p.tab, await readTabStructure(sheets, spreadsheetId, p.tab));
    }
    const structure = structureCache.get(p.tab);
    const dayCol = structure.dayColumns.find((d) => d.day === Number(p.date.slice(8, 10)));
    const row = structure.productRows.find((r) => r.name === p.matchedProductName);
    if (!dayCol || !row) {
      failed.push({ ...p, reason: "Sheet changed since preview was generated" });
      continue;
    }
    const sheetRow = structure.values[row.rowIndex] || [];
    if (cellHasData(sheetRow[dayCol.unitCol]) || cellHasData(sheetRow[dayCol.gmvCol])) {
      filledByDate.set(p.date, (filledByDate.get(p.date) || 0) + 1);
    }
    data.push({
      range: `'${p.tab}'!${colToA1(dayCol.unitCol)}${row.rowIndex + 1}`,
      values: [[p.qty]],
    });
    data.push({
      range: `'${p.tab}'!${colToA1(dayCol.gmvCol)}${row.rowIndex + 1}`,
      values: [[p.salesValue]],
    });
  }

  // Checked against the live sheet right now, not the earlier preview, so a
  // second upload (or a double click) can never silently overwrite a day that
  // was already entered.
  if (filledByDate.size > 0 && !confirmOverwrite) {
    return {
      needsConfirm: true,
      filledDates: [...filledByDate.entries()].map(([date, cells]) => ({ date, cells })),
      written: 0,
      failed,
    };
  }

  if (data.length > 0) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: { valueInputOption: "RAW", data },
    });
  }

  return { written: data.length / 2, failed };
}
