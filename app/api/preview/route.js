import { planPivotWrite } from "@/lib/sheetPivot";
import { SHEET_IDS } from "@/lib/sheets";

export const maxDuration = 60;

// Parsing happens in the browser now (see app/page.js) — a real daily export
// can exceed Vercel's ~4.5MB serverless request body limit, so the raw file
// never gets uploaded here. Only the already-aggregated (date, SKU) groups
// are sent, which stay tiny regardless of how many raw rows the file had.
export async function POST(req) {
  try {
    const body = await req.json();
    const { platform, groups, droppedForMissingFields, totalRawRows } = body;

    if (!platform || !Array.isArray(groups)) {
      return Response.json({ error: "platform and groups[] are required" }, { status: 400 });
    }

    const spreadsheetId = SHEET_IDS[platform];

    let plan = [];
    let sheetError = null;
    try {
      plan = await planPivotWrite(platform, spreadsheetId, groups);
    } catch (e) {
      sheetError = e.message;
    }

    const matched = plan.filter((p) => p.ok);
    const unmatched = plan.filter((p) => !p.ok);

    const filled = new Map();
    for (const p of matched) {
      if (p.alreadyFilled) filled.set(p.date, (filled.get(p.date) || 0) + 1);
    }
    const datesAlreadyFilled = [...filled.entries()]
      .map(([date, cells]) => ({ date, cells }))
      .sort((a, b) => a.date.localeCompare(b.date));

    const summary = {
      totalRawRows: totalRawRows ?? null,
      droppedForMissingFields: droppedForMissingFields ?? 0,
      groups: plan.length,
      matched: matched.length,
      unmatched: unmatched.length,
      totalQty: matched.reduce((s, p) => s + (p.qty || 0), 0),
      totalSales: matched.reduce((s, p) => s + (p.salesValue || 0), 0),
      datesAlreadyFilled,
    };

    return Response.json({ platform, matched, unmatched, summary, sheetError });
  } catch (err) {
    console.error(err);
    return Response.json({ error: err.message }, { status: 500 });
  }
}
