// integrations/gsheets-sync/index.js (ESM)
// Потужний синхронізатор: Авто-детект донорів, Двосторонній обмін, Чистка БД.
// Оптимізовано: бази даних відкриваються лише раз, що пришвидшує роботу в 10+ разів.

import dotenv from "dotenv";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

const safeKeys = ["SHEET_ID", "SHEET_NAME"];
for (const key of safeKeys) {
  if (typeof process.env[key] === "string") {
    process.env[key] = process.env[key].replace(/[\r\n]+/g, "").trim();
  }
}

import { getSheetsClient, readRange, batchUpdateValues } from "../../shared/gsheets.js";
import { logLine, normalizeIsbn13, sleep } from "../../shared/utils.js";
import { Database } from "../../shared/db.js";

const SHEET_ID = process.env.SHEET_ID;
const SHEET_NAME = process.env.SHEET_NAME || "source_urls";
const START_DONOR_COL_IDX = 8; // Колонка I
const ORANGE_COLOR = { red: 1.0, green: 0.6, blue: 0.0 };

const getDbConfig = (donorId) => {
  const id = donorId.replace(/\.(com\.ua|ua|in\.ua|store)$/, '');
  return {
    id: donorId,
    dbName: `${id}.sqlite`,
    tableName: id.replace(/-([a-z])/g, g => g[1].toUpperCase()) + "Books"
  };
};

async function main() {
  logLine("🚀", "Початок Глобальної Синхронізації...");

  const sheets = await getSheetsClient();
  const rows = await readRange(sheets, SHEET_ID, `${SHEET_NAME}!A1:Z`);
  if (!rows || rows.length < 1) return;

  let headers = rows[0];
  const donorsInSheet = new Set();
  for (let i = START_DONOR_COL_IDX; i < headers.length; i++) {
    if (headers[i]?.trim()) donorsInSheet.add(headers[i].trim());
  }

  // 1. АВТО-ДЕТЕКЦІЯ НОВИХ ПАРСЕРІВ
  const parsersPath = path.resolve(__dirname, "../../parsers");
  const folders = fs.readdirSync(parsersPath).filter(f => fs.lstatSync(path.join(parsersPath, f)).isDirectory());
  
  const headerUpdates = [];
  let nextColIdx = headers.length;

  for (const folder of folders) {
    const isPresent = Array.from(donorsInSheet).some(h => h.startsWith(folder));
    if (!isPresent) {
      logLine("➕", `Новий донор: ${folder}. Додаємо в колонку...`);
      const colLetter = String.fromCharCode(65 + nextColIdx);
      headerUpdates.push({ range: `${SHEET_NAME}!${colLetter}1`, values: [[folder]] });
      headers[nextColIdx] = folder;
      nextColIdx++;
    }
  }

  if (headerUpdates.length > 0) await batchUpdateValues(sheets, SHEET_ID, headerUpdates);

  // 2. ФОРМУВАННЯ СПИСКУ ДОНОРІВ
  const donorCols = [];
  for (let i = START_DONOR_COL_IDX; i < headers.length; i++) {
    const h = headers[i]?.trim();
    if (h) donorCols.push({ header: h, colIdx: i, ...getDbConfig(h) });
  }

  // 3. ПЕРЕД-ЗАВАНТАЖЕННЯ ДАНИХ ТА ВІДКРИТТЯ З'ЄДНАНЬ
  const dbCache = {}; 
  const sheetIsbns = new Set();
  const activeDatabases = {}; // Зберігаємо активні з'єднання для швидкого доступу

  for (const donor of donorCols) {
    dbCache[donor.header] = {};
    const db = new Database(donor.dbName);
    try {
      await db.connect();
      await db.ensureStandardTables(donor.tableName);
      activeDatabases[donor.header] = db; // Зберігаємо з'єднання
      
      // Беремо ОСТАННЄ додане посилання для кожного ISBN
      const records = await db.db.all(`SELECT ISBN, Url FROM ${donor.tableName} GROUP BY ISBN HAVING rowid = MAX(rowid)`);
      records.forEach(r => {
        const n = normalizeIsbn13(r.ISBN);
        if (n) dbCache[donor.header][n] = r.Url;
      });
    } catch (e) { 
      logLine("⚠️", `База ${donor.dbName} порожня або недоступна.`); 
    }
  }

  const updates = [];
  let revCount = 0, fwdCount = 0;

  // 4. ДВОСТОРОННЯ СИНХРОНІЗАЦІЯ
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const isbn = normalizeIsbn13(row[0]);
    if (!isbn) continue;
    sheetIsbns.add(isbn);

    for (const donor of donorCols) {
      const urlInSheet = (row[donor.colIdx] || "").trim();
      const urlInDb = dbCache[donor.header][isbn];

      // Reverse Sync: Sheet -> DB (якщо в таблиці є лінк)
      if (urlInSheet) {
        const db = activeDatabases[donor.header];
        if (db) {
          await db.quickUpdateBook(donor.tableName, urlInSheet, isbn);
          revCount++;
        }
      } 
      // Forward Sync: DB -> Sheet (якщо в таблиці порожньо)
      else if (urlInDb) {
        const colLetter = String.fromCharCode(65 + donor.colIdx);
        updates.push({ range: `${SHEET_NAME}!${colLetter}${i + 1}`, values: [[urlInDb]] });
        fwdCount++;
      }
    }
  }

  // 5. ОНОВЛЕННЯ ТАБЛИЦІ ТА КОЛЬОРУ
  if (updates.length > 0) {
    logLine("📤", `Оновлення Таблиці: ${fwdCount} лінків...`);
    await batchUpdateValues(sheets, SHEET_ID, updates);
    const formatReqs = updates.map(u => {
      const match = u.range.match(/([A-Z]+)(\d+)/);
      const col = match[1].charCodeAt(0) - 65, rIdx = parseInt(match[2]) - 1;
      return { repeatCell: { range: { sheetId: 0, startRowIndex: rIdx, endRowIndex: rIdx + 1, startColumnIndex: col, endColumnIndex: col + 1 }, cell: { userEnteredFormat: { textFormat: { foregroundColor: ORANGE_COLOR } } }, fields: "userEnteredFormat.textFormat.foregroundColor" } };
    });
    try { await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests: formatReqs } }); } catch (e) {}
  }

  // 6. ГЛОБАЛЬНА ЧИСТКА ТА ЗАКРИТТЯ З'ЄДНАНЬ
  logLine("🧹", "Нормалізація баз та закриття з'єднань...");
  const allowedIsbns = Array.from(sheetIsbns);
  
  for (const donor of donorCols) {
    const db = activeDatabases[donor.header];
    if (db) {
      try {
        await db.normalizeDatabase(donor.tableName, allowedIsbns);
      } catch (e) {
        // ігноруємо
      } finally {
        await db.close(); // Тепер безпечно закриваємо базу
      }
    }
  }

  logLine("🏁", "Синхронізація завершена!");
  logLine("📈", `Результат: Оновлено ${revCount} записів у БД, додано ${fwdCount} лінків у Google Sheets.`);
}

main().catch(err => logLine("❌", err.message));