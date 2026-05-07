// gsheets.js (ESM)
// Спрощена робота з Google Sheets API з абсолютними шляхами

import { google } from "googleapis";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "url";

// Визначаємо корінь монорепозиторію
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "../");

/**
 * Авторизація за допомогою credentials.json
 * @returns {import("googleapis").sheets_v4.Sheets}
 */
export async function getSheetsClient() {
  // 1. Читаємо назву файлу
  let keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS || "service-account.json";
  if (keyFile.startsWith("./")) keyFile = keyFile.slice(2);
  
  // 2. Формуємо строгий абсолютний шлях до кореня
  const keyPath = path.resolve(ROOT_DIR, keyFile);

  if (!fs.existsSync(keyPath)) {
    throw new Error(`Google ключі не знайдено за шляхом: ${keyPath}. Поклади файл ${keyFile} у корінь проекту.`);
  }

  // 3. КРИТИЧНО: Перезаписуємо змінну абсолютним шляхом.
  // Бібліотека googleapis автоматично тягне цю змінну. Якщо вона відносна,
  // при запуску воркспейсу Google шукатиме її не в тій папці і видасть помилку криптографії.
  process.env.GOOGLE_APPLICATION_CREDENTIALS = keyPath;

  const auth = new google.auth.GoogleAuth({
    keyFile: keyPath,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"]
  });

  const client = await auth.getClient();
  return google.sheets({ version: "v4", auth: client });
}

/**
 * Читає дані з діапазону.
 */
export async function readRange(sheets, spreadsheetId, range) {
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range
  });
  return res.data.values || [];
}

/**
 * Оновлює кілька діапазонів за один запит (batchUpdate).
 */
export async function batchUpdateValues(sheets, spreadsheetId, updates) {
  if (!updates || updates.length === 0) return;

  const data = updates.map(u => ({
    range: u.range,
    values: u.values
  }));

  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: {
      valueInputOption: "USER_ENTERED",
      data
    }
  });
}

/**
 * Додає нові рядки в кінець аркуша.
 */
export async function appendRows(sheets, spreadsheetId, range, values) {
  if (!values || values.length === 0) return;

  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range,
    valueInputOption: "USER_ENTERED",
    insertDataOption: "INSERT_ROWS",
    requestBody: { values }
  });
}