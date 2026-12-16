"use client";

import { useState, useCallback, useEffect } from "react";
import { PLATFORMS } from "@/lib/masterSkusClient";
import { PLATFORM_THEME } from "@/lib/platformTheme";
import { parseFile } from "@/lib/parsers";
import { aggregate } from "@/lib/aggregate";

// Fetch helper that never throws on a non-JSON response (e.g. Vercel's own
// "Request Entity Too Large" plain-text page) — without this, res.json()
// throws "Unexpected token 'R'..." and the UI shows a confusing crash
// instead of a readable error.
async function postJSON(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(res.ok ? "Server returned an unreadable response." : `Server error (${res.status}): ${text.slice(0, 200)}`);
  }
  if (!res.ok) {
    const err = new Error(data.error || "Request failed");
    err.data = data;
    throw err;
  }
  return data;
}

function PlatformBadge({ id, theme, size = 40 }) {
  const initial = theme.label.replace("Big ", "B").replace(" Instamart", "")[0];
  return (
    <div
      style={{
        width: size, height: size, borderRadius: size * 0.28,
        background: theme.color, color: theme.onColor,
        display: "flex", alignItems: "center", justifyContent: "center",
        fontWeight: 800, fontSize: size * 0.45, fontFamily: "system-ui, sans-serif",
        letterSpacing: -0.5, flexShrink: 0,
        boxShadow: `0 2px 10px -2px ${theme.color}99`,
      }}
    >
      {initial}
    </div>
  );
}

export default function Home() {
  const [platform, setPlatform] = useState("blinkit");
  const [access, setAccess] = useState(null);
  const [file, setFile] = useState(null);
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);
  const [committing, setCommitting] = useState(false);
  const [commitResult, setCommitResult] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [showFilledPopup, setShowFilledPopup] = useState(false);
  const [serverFilled, setServerFilled] = useState([]);

  const theme = PLATFORM_THEME[platform];

  useEffect(() => {
    fetch("/api/status")
      .then((r) => r.json())
      .then(setAccess)
      .catch(() => setAccess({}));
  }, []);

  const reset = () => {
    setPreview(null);
    setError(null);
    setCommitResult(null);
    setConfirmReplace(false);
    setShowFilledPopup(false);
    setServerFilled([]);
  };

  const handleFile = (f) => {
    reset();
    setFile(f);
  };

  const onDrop = useCallback((e) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) handleFile(f);
  }, []);

  const runPreview = async () => {
    if (!file) return;
    setLoading(true);
    reset();
    try {
      // Parsed and aggregated right here in the browser — the raw file never
      // goes to the server, since a real daily export can be larger than
      // Vercel's ~4.5MB request body limit. Only the small aggregated result
      // (one entry per date+SKU, not per raw row) is sent on.
      const arrayBuffer = await file.arrayBuffer();
      const parsedRows = parseFile(platform, file.name, arrayBuffer);
      if (parsedRows.length === 0) {
        throw new Error(`No rows could be read from this file for ${platform}. Check you selected the right platform for this file.`);
      }
      const droppedForMissingFields = parsedRows.filter((r) => !r.date || !r.sourceSkuName).length;
      const groups = aggregate(parsedRows);

      const data = await postJSON("/api/preview", {
        platform,
        groups,
        droppedForMissingFields,
        totalRawRows: parsedRows.length,
      });
      setPreview(data);
      if (data.summary?.datesAlreadyFilled?.length > 0) setShowFilledPopup(true);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  const commit = async () => {
    setCommitting(true);
    setError(null);
    try {
      const data = await postJSON("/api/commit", { platform, matched: preview.matched, confirmOverwrite: confirmReplace });
      setCommitResult(data);
    } catch (e) {
      if (e.data?.needsConfirm) {
        setServerFilled(e.data.filledDates || []);
        setShowFilledPopup(true);
      }
      setError(e.message);
    } finally {
      setCommitting(false);
    }
  };

  const sheetReady = access ? access[platform] : null;
  const filledDates = preview?.summary?.datesAlreadyFilled?.length ? preview.summary.datesAlreadyFilled : serverFilled;
  const needsReplaceConfirm = filledDates.length > 0;
  const commitBlocked =
    committing || !!commitResult || sheetReady === false || !preview || preview.matched.length === 0 ||
    (needsReplaceConfirm && !confirmReplace);

  return (
    <div
      style={{
        minHeight: "100vh",
        background: "linear-gradient(180deg, #fafafa 0%, #f4f4f5 100%)",
        fontFamily: "'Inter', system-ui, -apple-system, sans-serif",
        paddingBottom: 60,
      }}
    >
      {/* Top brand bar */}
      <div style={{ background: theme.color, transition: "background 0.25s ease" }}>
        <div style={{ maxWidth: 1100, margin: "0 auto", padding: "22px 24px", display: "flex", alignItems: "center", gap: 14 }}>
          <PlatformBadge id={platform} theme={theme} size={44} />
          <div>
            <div style={{ fontSize: 20, fontWeight: 800, color: theme.onColor, letterSpacing: -0.3 }}>
              Daily Sales Upload
            </div>
            <div style={{ fontSize: 13, color: theme.onColor, opacity: 0.75 }}>
              {theme.label} — drop today&apos;s export, review, commit
            </div>
          </div>
        </div>
      </div>

      {showFilledPopup && needsReplaceConfirm && (
        <div
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, padding: 16 }}
          onClick={() => setShowFilledPopup(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ background: "#fff", borderRadius: 16, padding: 24, maxWidth: 440, width: "100%", boxShadow: "0 20px 50px rgba(0,0,0,0.3)" }}
          >
            <div style={{ fontSize: 18, fontWeight: 800, color: "#92400e", marginBottom: 8 }}>
              Today&apos;s entry is already done
            </div>
            <div style={{ fontSize: 14, color: "#374151", lineHeight: 1.5, marginBottom: 16 }}>
              The {theme.label} sheet already has data for{" "}
              <b>{filledDates.map((d) => d.date).join(", ")}</b>
              {" "}({filledDates.reduce((s, d) => s + d.cells, 0)} cell(s) filled). Please check again before uploading it a second time.
            </div>
            <button
              onClick={() => setShowFilledPopup(false)}
              style={{ padding: "10px 20px", borderRadius: 10, border: "none", background: theme.color, color: theme.onColor, fontWeight: 700, fontSize: 14, cursor: "pointer" }}
            >
              OK, I&apos;ll check
            </button>
          </div>
        </div>
      )}

      <main style={{ maxWidth: 1100, margin: "0 auto", padding: "28px 24px" }}>
        {/* Platform picker as tabs */}
        <div style={{ display: "flex", gap: 8, marginBottom: 24, flexWrap: "wrap" }}>
          {PLATFORMS.map((p) => {
            const t = PLATFORM_THEME[p.id];
            const active = p.id === platform;
            const ok = access ? access[p.id] : null;
            return (
              <button
                key={p.id}
                onClick={() => { setPlatform(p.id); setFile(null); reset(); }}
                style={{
                  display: "flex", alignItems: "center", gap: 8,
                  padding: "8px 14px 8px 8px",
                  borderRadius: 999,
                  border: active ? `2px solid ${t.color}` : "2px solid transparent",
                  background: active ? t.soft : "#fff",
                  cursor: "pointer",
                  boxShadow: active ? "0 1px 3px rgba(0,0,0,0.08)" : "0 1px 2px rgba(0,0,0,0.04)",
                  transition: "all 0.15s ease",
                }}
              >
                <PlatformBadge id={p.id} theme={t} size={24} />
                <span style={{ fontSize: 14, fontWeight: active ? 700 : 500, color: active ? t.softText : "#374151" }}>
                  {p.label}
                </span>
                {access && (
                  <span
                    title={ok ? "Sheet access OK" : "No sheet access yet"}
                    style={{
                      width: 8, height: 8, borderRadius: 99,
                      background: ok ? "#22c55e" : "#f59e0b",
                      marginLeft: 2,
                    }}
                  />
                )}
              </button>
            );
          })}
        </div>

        {access && sheetReady === false && (
          <div style={{
            marginBottom: 18, padding: "10px 14px", borderRadius: 10,
            background: "#fffbeb", border: "1px solid #fde68a", color: "#92400e", fontSize: 13.5,
          }}>
            This sheet hasn&apos;t been shared with the sync account yet. Preview still works, but committing is blocked until access is granted.
          </div>
        )}

        {/* Upload card */}
        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDrop}
          style={{
            border: `2px dashed ${dragOver ? theme.color : "#d4d4d8"}`,
            borderRadius: 16,
            padding: "44px 24px",
            textAlign: "center",
            background: dragOver ? theme.soft : "#fff",
            marginBottom: 18,
            boxShadow: "0 1px 2px rgba(0,0,0,0.04)",
            transition: "all 0.15s ease",
          }}
        >
          <div style={{ marginBottom: 14 }}>
            <PlatformBadge id={platform} theme={theme} size={48} />
          </div>
          <label
            style={{
              display: "inline-block", padding: "9px 18px", borderRadius: 10,
              background: theme.color, color: theme.onColor, fontWeight: 700, fontSize: 14,
              cursor: "pointer", marginBottom: 10,
            }}
          >
            Choose file
            <input
              type="file"
              accept=".csv,.xlsx,.xls"
              onChange={(e) => e.target.files?.[0] && handleFile(e.target.files[0])}
              style={{ display: "none" }}
            />
          </label>
          <div style={{ color: "#71717a", fontSize: 13.5 }}>
            {file ? `Selected: ${file.name}` : "or drag a CSV/XLSX file here"}
          </div>
        </div>

        <button
          onClick={runPreview}
          disabled={!file || loading}
          style={{
            padding: "10px 22px", fontSize: 14, fontWeight: 700,
            background: !file ? "#e4e4e7" : "#18181b", color: !file ? "#a1a1aa" : "#fff",
            border: "none", borderRadius: 10,
            cursor: file ? "pointer" : "not-allowed", opacity: loading ? 0.6 : 1,
            boxShadow: file ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
          }}
        >
          {loading ? "Parsing…" : "Preview"}
        </button>

        {error && (
          <div style={{ marginTop: 16, padding: 12, background: "#fef2f2", color: "#991b1b", borderRadius: 10, border: "1px solid #fecaca", fontSize: 13.5 }}>
            {error}
          </div>
        )}

        {preview && preview.sheetError && (
          <div style={{ marginTop: 24, padding: 14, background: "#fef2f2", color: "#991b1b", borderRadius: 10, border: "1px solid #fecaca", fontSize: 13.5 }}>
            Couldn&apos;t read the live {theme.label} sheet, so nothing could be matched or committed: {preview.sheetError}
          </div>
        )}

        {preview && !preview.sheetError && (
          <div style={{ marginTop: 32 }}>
            <div style={{ display: "flex", gap: 10, marginBottom: 14, flexWrap: "wrap" }}>
              {[
                { label: "Days x SKUs", value: preview.summary.groups, tone: "#374151", bg: "#f4f4f5" },
                { label: "Total qty", value: preview.summary.totalQty, tone: "#374151", bg: "#f4f4f5" },
                { label: "Total sales", value: preview.summary.totalSales.toLocaleString("en-IN", { maximumFractionDigits: 0 }), tone: "#065f46", bg: "#ecfdf5" },
                { label: "Unmatched", value: preview.summary.unmatched, tone: preview.summary.unmatched ? "#991b1b" : "#374151", bg: preview.summary.unmatched ? "#fef2f2" : "#f4f4f5" },
              ].map((s) => (
                <div key={s.label} style={{ background: s.bg, borderRadius: 10, padding: "8px 14px" }}>
                  <div style={{ fontSize: 11, color: s.tone, opacity: 0.75, fontWeight: 600, textTransform: "uppercase", letterSpacing: 0.3 }}>{s.label}</div>
                  <div style={{ fontSize: 18, fontWeight: 800, color: s.tone }}>{s.value}</div>
                </div>
              ))}
            </div>

            {needsReplaceConfirm && (
              <div style={{ marginBottom: 14, padding: "12px 14px", borderRadius: 10, background: "#fffbeb", border: "1px solid #f59e0b", color: "#92400e", fontSize: 13.5 }}>
                <b>Entry already done for {filledDates.map((d) => d.date).join(", ")}.</b> Please check again. Writing now will replace the numbers already in the sheet.
                <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, cursor: "pointer", fontWeight: 600 }}>
                  <input type="checkbox" checked={confirmReplace} onChange={(e) => setConfirmReplace(e.target.checked)} />
                  I&apos;ve checked — replace the existing numbers
                </label>
              </div>
            )}

            {preview.summary.droppedForMissingFields > 0 && (
              <div style={{ marginBottom: 14, padding: "10px 14px", borderRadius: 10, background: "#fffbeb", border: "1px solid #fde68a", color: "#92400e", fontSize: 13.5 }}>
                {preview.summary.droppedForMissingFields} row(s) in the file had no date or SKU name and were ignored.
              </div>
            )}

            {preview.unmatched.length > 0 && (
              <div style={{ marginBottom: 14, padding: "10px 14px", borderRadius: 10, background: "#fef2f2", border: "1px solid #fecaca", color: "#991b1b", fontSize: 13.5 }}>
                {preview.unmatched.length} SKU/date combo(s) couldn&apos;t be matched to a row in the sheet — they will be skipped on commit. Add the product to the sheet or fix the name, then re-upload.
              </div>
            )}

            <div style={{ maxHeight: 480, overflow: "auto", border: "1px solid #e4e4e7", borderRadius: 14, background: "#fff" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead style={{ position: "sticky", top: 0, background: "#fafafa", zIndex: 1 }}>
                  <tr>
                    {["", "Date", "Source SKU Name", "Matched to sheet row", "Qty", "Sales"].map((h) => (
                      <th key={h} style={{ textAlign: "left", padding: "10px 12px", borderBottom: "1px solid #e4e4e7", fontWeight: 600, color: "#52525b" }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.unmatched.map((r, idx) => (
                    <tr key={`u${idx}`} style={{ background: "#fef2f2" }}>
                      <td style={{ padding: "8px 12px", borderBottom: "1px solid #f4f4f5" }}>
                        <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 99, background: "#ef4444" }} />
                      </td>
                      <td style={{ padding: "8px 12px", borderBottom: "1px solid #f4f4f5" }}>{r.date}</td>
                      <td style={{ padding: "8px 12px", borderBottom: "1px solid #f4f4f5" }}>{r.sourceSkuName}</td>
                      <td style={{ padding: "8px 12px", borderBottom: "1px solid #f4f4f5", color: "#b91c1c" }}>{r.reason}</td>
                      <td style={{ padding: "8px 12px", borderBottom: "1px solid #f4f4f5" }}>{r.qty}</td>
                      <td style={{ padding: "8px 12px", borderBottom: "1px solid #f4f4f5" }}>{r.salesValue}</td>
                    </tr>
                  ))}
                  {preview.matched.map((r, idx) => (
                    <tr key={idx}>
                      <td style={{ padding: "8px 12px", borderBottom: "1px solid #f4f4f5" }}>
                        <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 99, background: "#22c55e" }} />
                      </td>
                      <td style={{ padding: "8px 12px", borderBottom: "1px solid #f4f4f5" }}>{r.date}</td>
                      <td style={{ padding: "8px 12px", borderBottom: "1px solid #f4f4f5" }}>{r.sourceSkuName}</td>
                      <td style={{ padding: "8px 12px", borderBottom: "1px solid #f4f4f5" }}>{r.matchedProductName}</td>
                      <td style={{ padding: "8px 12px", borderBottom: "1px solid #f4f4f5" }}>{r.qty}</td>
                      <td style={{ padding: "8px 12px", borderBottom: "1px solid #f4f4f5" }}>{r.salesValue}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <button
              onClick={commit}
              disabled={commitBlocked}
              style={{
                marginTop: 18, padding: "11px 24px", fontSize: 14, fontWeight: 700,
                background: commitBlocked ? "#e4e4e7" : theme.color,
                color: commitBlocked ? "#a1a1aa" : theme.onColor,
                border: "none", borderRadius: 10,
                cursor: commitBlocked ? "not-allowed" : "pointer",
                opacity: committing ? 0.6 : 1,
                boxShadow: commitBlocked ? "none" : `0 2px 10px -2px ${theme.color}99`,
              }}
            >
              {committing
                ? "Committing…"
                : commitResult
                ? "Already written"
                : sheetReady === false
                ? "Sheet not shared with sync account yet"
                : preview.matched.length === 0
                ? "Nothing matched to commit"
                : needsReplaceConfirm && !confirmReplace
                ? "Tick the box above to replace existing entry"
                : needsReplaceConfirm
                ? `Replace ${preview.matched.length} value(s) in ${theme.label} sheet`
                : `Write ${preview.matched.length} value(s) into ${theme.label} sheet`}
            </button>

            {commitResult && (
              <div style={{ marginTop: 16, padding: 14, background: "#ecfdf5", color: "#065f46", borderRadius: 10, border: "1px solid #a7f3d0", fontSize: 14 }}>
                Done — wrote {commitResult.written} SKU/date cell(s) into the {theme.label} sheet.
                {commitResult.failed?.length > 0 && ` ${commitResult.failed.length} failed — sheet may have changed mid-commit.`}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
