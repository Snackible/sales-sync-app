import { writeMatchedRows } from "@/lib/sheetPivot";
import { SHEET_IDS } from "@/lib/sheets";

export const maxDuration = 60;

export async function POST(req) {
  try {
    const body = await req.json();
    const { platform, matched, confirmOverwrite } = body;

    if (!platform || !SHEET_IDS[platform] || !Array.isArray(matched)) {
      return Response.json({ error: "platform and matched[] are required" }, { status: 400 });
    }
    if (matched.length === 0) {
      return Response.json({ error: "Nothing matched to commit." }, { status: 400 });
    }

    const result = await writeMatchedRows(SHEET_IDS[platform], matched, {
      confirmOverwrite: confirmOverwrite === true,
    });

    if (result.needsConfirm) {
      const dates = result.filledDates.map((d) => d.date).join(", ");
      return Response.json(
        {
          error: `Entry for ${dates} is already done in the sheet. Please check again before replacing it.`,
          needsConfirm: true,
          filledDates: result.filledDates,
        },
        { status: 409 }
      );
    }
    return Response.json({ platform, ...result });
  } catch (err) {
    console.error(err);
    return Response.json({ error: err.message }, { status: 500 });
  }
}
