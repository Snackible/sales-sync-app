import { google } from "googleapis";

export const SHEET_IDS = {
  blinkit: "1kJqMoIFMd5ZqOybd4cIThlNXW7EZkUOrvLmLaLR2LhY",
  bigbasket: "1JhKEC2fbSoAHbDVoxk4tcWOALbwrM3iiokophWw4Ca4",
  swiggy: "1dqfnaSoDmCVhOVD5E2RhY-e1zgigkMIZeqtKSR7Ms_M",
  zepto: "1A7ESTA-vqbdxrElAsrejaB4wavewFIu2yZ9PDwddkbc",
};

function getAuth() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON env var is not set");
  const credentials = JSON.parse(raw);
  return new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
}

export async function getSheetsClient() {
  const auth = getAuth();
  return google.sheets({ version: "v4", auth });
}
