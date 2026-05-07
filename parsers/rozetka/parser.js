// parsers/rozetka/parser.js (ESM)
// Читає чергу з Google Sheets (source_urls), підтримує start.txt.
// Впроваджено загальні покращення (обробка 404, суворий статус, нормалізація ISBN).

import dotenv from "dotenv";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

// Завантаження змінних оточення з кореня проекту
const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

const safeKeys = ["SHEET_ID", "SHEET_NAME", "GOOGLE_APPLICATION_CREDENTIALS"];
for (const key of safeKeys) {
  if (typeof process.env[key] === "string") {
    process.env[key] = process.env[key].replace(/[\r\n]+/g, "").trim();
  }
}

import { Database } from "../../shared/db.js";
import { launchPuppeteer } from "../../shared/browser.js";
import { logLine, sleep, normSpace, digitsOnly, normalizeIsbn13 } from "../../shared/utils.js";
import { getSheetsClient, readRange } from "../../shared/gsheets.js";
import * as cheerio from "cheerio";

export const CONFIG = { 
  id: "rozetka", 
  dbName: "rozetka.sqlite", 
  tableName: "rozetkaBooks", 
  sheetHeader: "rozetka.com.ua" 
};

// Допоміжна функція для уникнення дублікатів
function addUnique(item, arr) {
  const clean = String(item || '').trim();
  if (clean && !arr.includes(clean)) {
    arr.push(clean);
  }
}

// Експортуємо функцію парсингу на випадок використання в глобальному оркестраторі
export async function parseRozetkaData(url, isbn, page) {
  // 1. Отримуємо response для перевірки статус-коду
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const status = response ? response.status() : 0;

  // 2. Очікуємо ключові елементи
  await page.waitForSelector('h1, .product-price__big', { timeout: 15000 }).catch(() => {});

  const domHtml = await page.content();
  const $ = cheerio.load(domHtml);

  // ==========================================
  // 3. ПЕРЕВІРКА НА 404 АБО ПОМИЛКУ
  // ==========================================
  const pageTitle = $('title').text().toLowerCase();
  const isError = status >= 400 || pageTitle.includes('404') || pageTitle.includes('не знайдено');

  if (isError) {
    logLine("⚠️", `[rozetka] Сторінка недоступна (HTTP ${status} / 404). Затираємо ціни та статус... -> ${url}`);
    
    const db = new Database(CONFIG.dbName);
    await db.connect();
    await db.db.run(
      `UPDATE ${CONFIG.tableName} SET Price = '', OldPrice = '', Status = 'Немає в наявності', ParsingDate = ? WHERE Url = ?`,
      [new Date().toISOString(), url]
    );
    await db.close();
    
    return null; 
  }

  // ==========================================
  // 4. ХАРАКТЕРИСТИКИ ТА ISBN
  // ==========================================
  let rawIsbn = isbn || "";
  const chars = [];
  
  $('#characteristics-block .item').each((i, el) => {
    const label = normSpace($(el).find('.label').text().replace(/:$/, ''));
    const values = $(el).find('ul.sub-list li').map((_, li) => normSpace($(li).text())).get().join('; ');
    
    if (label && values) {
      chars.push({ label, value: values });
      if (!rawIsbn && label.toUpperCase().includes('ISBN')) {
        rawIsbn = values;
      }
    }
  });

  // Обов'язково пропускаємо ISBN через нормалізатор (прибирає дефіси та сміття)
  const parsedIsbn = normalizeIsbn13(rawIsbn);

  // ==========================================
  // 5. ЦІНИ
  // ==========================================
  const newPriceText = $('.product-price__big').first().text();
  const oldPriceText = $('.product-price__small').first().text();

  const finalPrice = digitsOnly(newPriceText);
  const finalOldPrice = digitsOnly(oldPriceText);

  // ==========================================
  // 6. СТАТУС НАЯВНОСТІ
  // ==========================================
  let statusText = normSpace($('.status-label').text()) || normSpace($('.product-archive__heading').text()) || "В наявності";
  if (!finalPrice) {
    statusText = "Немає в наявності";
  }

  // ==========================================
  // 7. ЗОБРАЖЕННЯ ТА КРИХТИ (з дедуплікацією)
  // ==========================================
  const images = [];
  $('img.object-contain').each((_, el) => {
    addUnique($(el).attr('src'), images);
  });

  const breadcrumbs = [];
  $('[data-testid="crumb_item"] a').slice(1).each((_, el) => {
    addUnique(normSpace($(el).text()), breadcrumbs);
  });

  // ==========================================
  // 8. ФОРМУВАННЯ ОБ'ЄКТА
  // ==========================================
  return {
    Url: url,
    H1: normSpace($('h1').first().text()),
    SeoTitle: normSpace($('title').text()),
    SeoDescription: normSpace($('meta[name="description"]').attr('content')),
    ISBN: parsedIsbn,
    Price: finalPrice,
    OldPrice: finalOldPrice,
    Status: statusText,
    Description: normSpace($('.product-about__description-content').text()),
    Images: JSON.stringify(images),
    Preview: "[]",
    Characteristics: JSON.stringify(chars),
    Breadcrumbs: JSON.stringify(breadcrumbs),
    ParsingDate: new Date().toISOString()
  };
}

async function main() {
  logLine("🚀", `Старт парсингу ${CONFIG.id} (джерело: Google Sheets)`);

  if (!process.env.SHEET_ID) {
    logLine("❌", "Відсутній SHEET_ID в .env");
    return;
  }

  // 1. Отримуємо дані з Google Таблиці
  logLine("📥", "Завантаження таблиці source_urls...");
  const sheets = await getSheetsClient();
  const sheetName = process.env.SHEET_NAME || 'source_urls';
  const rows = await readRange(sheets, process.env.SHEET_ID, `${sheetName}!A:Z`);

  if (!rows || rows.length < 2) {
    logLine("❌", "Таблиця порожня.");
    return;
  }

  const headers = rows[0];
  const colIdx = headers.findIndex(h => h.trim() === CONFIG.sheetHeader);

  if (colIdx === -1) {
    logLine("❌", `Колонку ${CONFIG.sheetHeader} не знайдено в таблиці.`);
    return;
  }

  // 2. Підключаємо БД
  const db = new Database(CONFIG.dbName);
  await db.connect();
  await db.ensureStandardTables(CONFIG.tableName);

  // Отримуємо список URL, які вже повністю розпарсені
  const existing = await db.db.all(`SELECT Url FROM ${CONFIG.tableName} WHERE Price IS NOT NULL AND Price != ''`);
  const parsedSet = new Set(existing.map(r => r.Url));

  // 3. Підтримка start.txt
  const startFile = path.join(__dirname, 'start.txt');
  let startRow = 2;
  
  if (fs.existsSync(startFile)) {
    startRow = parseInt(fs.readFileSync(startFile, 'utf8')) || 2;
    logLine("📄", `Знайдено start.txt. Починаємо з рядка ${startRow}`);
  }

  // Формуємо чергу
  const urlsToParse = [];
  for (let i = startRow - 1; i < rows.length; i++) {
    if (!rows[i]) continue;
    const isbn = normalizeIsbn13(rows[i][0]); // Одразу нормалізуємо з таблиці
    const url = rows[i][colIdx]?.trim();

    // Беремо тільки якщо є URL, є ISBN і цей URL ще не розпарсений
    if (url && isbn && !parsedSet.has(url)) {
      urlsToParse.push({ Url: url, ISBN: isbn, rowNum: i + 1 });
    }
  }

  if (urlsToParse.length === 0) {
    logLine("🟢", "Немає нових посилань для парсингу з таблиці.");
    await db.close();
    return;
  }

  logLine("📊", `У черзі на парсинг: ${urlsToParse.length} посилань`);

  // 4. Запуск браузера та збір даних
  const { browser, createPage } = await launchPuppeteer(true, true);
  const page = await createPage();

  const batch = urlsToParse.slice(0, 30);

  for (const item of batch) {
    try {
      logLine("📥", `[Рядок ${item.rowNum}] Обробка: ${item.Url}`);
      
      const data = await parseRozetkaData(item.Url, item.ISBN, page);
      
      // Зберігаємо тільки якщо функція не повернула null (наприклад, через 404 помилку)
      if (data) {
        await db.saveBookData(CONFIG.tableName, data);
        logLine("✅", `Збережено: ${data.H1} | ISBN: ${data.ISBN}`);
      }

      fs.writeFileSync(startFile, String(item.rowNum + 1), 'utf8');
      await sleep(2000);
    } catch (e) {
      logLine("❌", `Помилка ${item.Url}: ${e.message}`);
    }
  }

  await page.close();
  await browser.close();
  await db.close();
  logLine("🏁", "Цикл парсингу завершено.");
}

// Запуск, якщо файл викликано напряму
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(err => logLine("❌", err.message));
}