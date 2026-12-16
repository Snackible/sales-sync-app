import { google } from "googleapis";
import { SHEET_IDS } from "@/lib/sheets";

async function checkAccess(spreadsheetId) {
  try {
    const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    if (!raw) return false;
    const credentials = JSON.parse(raw);
    const auth = new google.auth.GoogleAuth({
      credentials,
      scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
    });
    const sheets = google.sheets({ version: "v4", auth });
    await sheets.spreadsheets.get({ spreadsheetId, fields: "properties.title" });
    return true;
  } catch {
    return false;
  }
}

export async function GET() {
  const entries = await Promise.all(
    Object.entries(SHEET_IDS).map(async ([platform, id]) => [platform, await checkAccess(id)])
  );
  return Response.json(Object.fromEntries(entries));
}
