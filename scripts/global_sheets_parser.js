// scripts/global_sheets_parser.js (ESM)
// Оркестратор парсингу. Читає source_urls рядок за рядком.
// АКТУАЛІЗУЄ дані, якщо з останнього парсингу пройшло більше UPDATE_INTERVAL_HOURS,
// АБО якщо запис був створений чекером, але ще не має розпаршених даних.
// Підтримує прапорець --stock-only для парсингу тільки товарів у наявності.

import dotenv from "dotenv";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });

import { getSheetsClient, readRange } from "../shared/gsheets.js";
import { Database } from "../shared/db.js";
import { launchPuppeteer } from "../shared/browser.js";
import { logLine, normalizeIsbn13, sleep } from "../shared/utils.js";

const SHEET_ID = process.env.SHEET_ID;
const SHEET_NAME = process.env.SHEET_NAME || "source_urls";
const START_FILE = path.resolve(__dirname, "../data/start_parser.txt");
const ERROR_FILE = path.resolve(__dirname, "../data/error_parser.txt");

// Читаємо налаштування з .env (з фолбеком на значення за замовчуванням)
const START_DONOR_COL_IDX = parseInt(process.env.START_DONOR_COL_IDX, 10) || 8; 
const UPDATE_INTERVAL_HOURS = parseInt(process.env.UPDATE_INTERVAL_HOURS, 10) || 48; 
const COL_QTY = 5; // Колонка F (SkyQuantity)

// Перевіряємо, чи запущено скрипт з прапорцем "тільки в наявності"
const isStockOnly = process.argv.includes('--stock-only');

function logErrorToFile(msg) {
  const time = new Date().toLocaleString("uk-UA");
  fs.appendFileSync(ERROR_FILE, `[${time}] ${msg}\n`, "utf8");
}

async function main() {
  logLine("🚀", "Запуск Глобального Парсера (Актуалізація даних)...");
  logLine("⚙️", `Інтервал оновлення: ${UPDATE_INTERVAL_HOURS} год, Старт донорів з колонки: ${START_DONOR_COL_IDX}`);
  
  if (isStockOnly) {
    logLine("📦", "УВІМКНЕНО РЕЖИМ: Парсити тільки товари в наявності (SkyQuantity > 0)");
  }

  if (!SHEET_ID) {
    logLine("❌", "Відсутній SHEET_ID в .env");
    return;
  }

  const sheets = await getSheetsClient();
  const rows = await readRange(sheets, SHEET_ID, `${SHEET_NAME}!A:Z`);
  if (!rows || rows.length < 2) {
    logLine("❌", "Таблиця порожня або відсутні дані.");
    return;
  }

  const headers = rows[0];
  const activeModules = [];

  for (let i = START_DONOR_COL_IDX; i < headers.length; i++) {
    const header = headers[i]?.trim();
    if (!header) continue;

    const folderName = header.replace(/\.(com\.ua|ua|in\.ua|store)$/, '');
    const parserPath = path.resolve(__dirname, `../parsers/${folderName}/parser.js`);

    if (fs.existsSync(parserPath)) {
      try {
        const moduleUrl = pathToFileURL(parserPath).href;
        const parserModule = await import(moduleUrl);
        const parseFn = parserModule.parseData || parserModule.parseRozetkaData;
        
        if (parserModule.CONFIG && parseFn) {
          const db = new Database(parserModule.CONFIG.dbName);
          await db.connect();
          await db.ensureStandardTables(parserModule.CONFIG.tableName);
          
          activeModules.push({ header, colIdx: i, config: parserModule.CONFIG, parseFn, db });
          logLine("🔌", `Підключено модуль: ${folderName}`);
        }
      } catch (e) {
        logLine("⚠️", `Помилка завантаження модуля ${folderName}: ${e.message}`);
      }
    }
  }

  if (activeModules.length === 0) return;

  let startRow = 2;
  if (fs.existsSync(START_FILE)) {
    startRow = parseInt(fs.readFileSync(START_FILE, "utf8")) || 2;
    logLine("📄", `Відновлюємо роботу з рядка ${startRow}`);
  }

  const isHeadless = process.env.HEADLESS !== "0";
  const { browser, createPage } = await launchPuppeteer(isHeadless, true);
  let page = await createPage();
  let processedCount = 0;

  for (let r = startRow - 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row) continue;

    const isbn = normalizeIsbn13(row[0]);
    if (!isbn) continue; 

    const rowNum = r + 1;

    // Фільтрація по залишках, якщо увімкнено прапорець
    if (isStockOnly) {
      const skyQuantity = parseInt(row[COL_QTY] || '0', 10);
      if (isNaN(skyQuantity) || skyQuantity <= 0) {
        logLine("⏩", `[Рядок ${rowNum}] Пропуск ISBN: ${isbn} (Залишок: ${skyQuantity || 0} шт)`);
        // Зберігаємо прогрес, щоб не почати знову, якщо зупинимо скрипт
        fs.writeFileSync(START_FILE, String(rowNum + 1), "utf8");
        continue;
      }
    }

    logLine("▶️", `[Рядок ${rowNum}] Обробка ISBN: ${isbn}...`);

    for (const mod of activeModules) {
      const url = row[mod.colIdx]?.trim();
      if (!url) continue;

      try {
        // ПЕРЕВІРКА АКТУАЛЬНОСТІ ТА НАЯВНОСТІ РЕАЛЬНИХ ДАНИХ
        const existing = await mod.db.db.get(
          `SELECT ParsingDate, Status FROM ${mod.config.tableName} WHERE Url = ?`, [url]
        );
        
        // Якщо запис існує і в нього є статус (розпарсений повністю)
        if (existing && existing.ParsingDate && existing.Status !== null) {
          const hoursSince = (Date.now() - new Date(existing.ParsingDate).getTime()) / (1000 * 60 * 60);
          
          if (hoursSince < UPDATE_INTERVAL_HOURS) {
            logLine("⏩", `  -> Пропуск [${mod.config.id}]: оновлено ${Math.round(hoursSince)} год тому`);
            continue; 
          }
        } else if (existing && existing.Status === null) {
          logLine("⚡", `  -> Запуск [${mod.config.id}]: знайдено 'заглушку' від чекера, потрібен повний парсинг`);
        }

        logLine("📥", `  -> Парсинг [${mod.config.id}]: ${url}`);
        const data = await mod.parseFn(url, isbn, page);
        
        if (data) {
          await mod.db.saveBookData(mod.config.tableName, data);
          logLine("✅", `  -> Оновлено: ${data.H1} | Ціна: ${data.Price} | Статус: ${data.Status}`);
          processedCount++;
          await sleep(2000); 
        }

      } catch (err) {
        logLine("❌", `  -> Помилка [${mod.config.id}]: ${err.message}`);
        if (err.message.includes("Target closed") || err.message.includes("Session closed")) {
          try { await page.close(); } catch(e){}
          page = await createPage();
        }
      }
    }

    fs.writeFileSync(START_FILE, String(rowNum + 1), "utf8");

    if (processedCount > 0 && processedCount % 50 === 0) {
      try { await page.close(); page = await createPage(); } catch(e){}
    }
  }

  await page.close();
  await browser.close();
  for (const mod of activeModules) await mod.db.close();

  if (fs.existsSync(START_FILE)) fs.unlinkSync(START_FILE);
  logLine("🏁", "Цикл парсингу успішно завершено! Всі товари актуалізовано.");
}

main().catch(err => {
  logLine("❌", `Критична помилка: ${err.message}`);
  process.exit(1);
});