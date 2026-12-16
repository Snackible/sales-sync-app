// Shared between the browser (page.js, right after parsing) and the server
// (sheetPivot.js, as a safety net) so both sides sum rows into (date, SKU)
// groups the exact same way — the sheet has no city column, so every city's
// numbers for a given SKU/date are summed into one cell.
export function aggregate(normalizedRows) {
  const groups = new Map();
  for (const r of normalizedRows) {
    if (!r.date || !r.sourceSkuName) continue;
    const key = `${r.date}||${r.sourceSkuName}`;
    if (!groups.has(key)) {
      groups.set(key, { date: r.date, sourceSkuName: r.sourceSkuName, qty: 0, salesValue: 0 });
    }
    const g = groups.get(key);
    g.qty += r.qty || 0;
    g.salesValue += r.salesValue || 0;
  }
  return [...groups.values()];
}
