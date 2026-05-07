// parsers/yakaboo/checker.js (ESM)
// Швидко перевіряє Url, витягує ISBN та маркує UrlType для Yakaboo.
// Враховує захист Cloudflare та специфічну верстку.

import { Database } from "../../shared/db.js";
import { launchPuppeteer } from "../../shared/browser.js";
import { normalizeIsbn13, logLine, sleep } from "../../shared/utils.js";
import * as cheerio from "cheerio";
import { fileURLToPath } from "node:url";

export const CONFIG = {
  id: "yakaboo",
  dbName: "yakaboo.sqlite",
  tableName: "yakabooBooks"
};

/**
 * Основна функція перевірки одного посилання
 */
export async function singleChecker(url, page, db) {
  try {
    // 1. ЗАВАНТАЖЕННЯ СТОРІНКИ З ОБХОДОМ БЛОКУВАННЯ
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    const status = response ? response.status() : 0;

    if (status >= 400 && status !== 404) {
      logLine("🛡️", `[${CONFIG.id}] Можливе блокування (Status ${status}). Чекаємо...`);
      await sleep(5000);
    }

    let html = await page.content();

    // Перевірка на Cloudflare "Just a moment"
    if (html.toLowerCase().includes("just a moment") || html.toLowerCase().includes("cf-challenge")) {
      logLine("🛡️", `[${CONFIG.id}] Виявлено Cloudflare. Очікуємо вирішення (15 сек)...`);
      await sleep(15000);
      html = await page.content();
    }

    const $ = cheerio.load(html);

    // 2. ПЕРЕВІРКА НА ВІДСУТНІСТЬ СТОРІНКИ
    const title = $('title').text().toLowerCase();
    if (status === 404 || title.includes('не знайдено') || title.includes('404')) {
       await db.db.run(`UPDATE Urls SET UrlType = 'error' WHERE Url = ?`, [url]);
       logLine("⚠️", `[${CONFIG.id}] Сторінка не існує -> ${url}`);
       return { status: 'error' };
    }

    let rawIsbn = "";
    let isPaperBook = false;

    // ==========================================
    // 3. ПОШУК ISBN (Три методи)
    // ==========================================

    // 3.1 Пошук у "сирому" HTML через Regex (JSON дані)
    // Шукаємо: "attribute_label":"ISBN","label":"978..." або "book_isbn":"978..."
    const isbnRegex1 = /"attribute_label"\s*:\s*"ISBN"\s*,\s*"label"\s*:\s*"([^"]+)"/i;
    const isbnRegex2 = /"book_isbn"\s*:\s*"([^"]+)"/i;
    
    const match1 = html.match(isbnRegex1);
    const match2 = html.match(isbnRegex2);
    
    if (match1) rawIsbn = match1[1];
    else if (match2) rawIsbn = match2[1];

    // 3.2 Пошук у характеристиках через DOM
    if (!rawIsbn || !normalizeIsbn13(rawIsbn)) {
      $('.char').each((_, el) => {
        const charTitle = $(el).find('.char__title').text().trim().toUpperCase();
        if (charTitle.includes('ISBN')) {
          rawIsbn = $(el).find('.char__value').text().trim();
        }
      });
    }

    const isbn = normalizeIsbn13(rawIsbn);

    // Якщо ISBN немає - це не книга або сторінка не завантажилась коректно
    if (!isbn) {
      await db.db.run(`UPDATE Urls SET UrlType = 'not_book' WHERE Url = ?`, [url]);
      logLine("🗑️", `[${CONFIG.id}] Пропущено (ISBN не знайдено) -> ${url}`);
      return { status: 'not_book' };
    }

    // ==========================================
    // 4. ПЕРЕВІРКА ТИПУ (Паперова)
    // ==========================================

    // 4.1 Пошук у JSON через Regex
    // Шукаємо: "Тип","label":"Паперова"
    const typeRegex = /"Тип"\s*,\s*"label"\s*:\s*"Паперова"/i;
    if (typeRegex.test(html)) {
      isPaperBook = true;
    }

    // 4.2 Пошук через кнопки форматів (selected format)
    if (!isPaperBook) {
      const selectedFormat = $('.ui-btn-format.selected .format__text').text().trim().toLowerCase();
      if (selectedFormat.includes('паперова')) {
        isPaperBook = true;
      }
    }

    // 4.3 Пошук у таблиці характеристик
    if (!isPaperBook) {
      $('.char').each((_, el) => {
        const charTitle = $(el).find('.char__title').text().trim().toLowerCase();
        if (charTitle.includes('тип')) {
          const charValue = $(el).find('.char__value').text().trim().toLowerCase();
          if (charValue.includes('паперова')) isPaperBook = true;
        }
      });
    }

    // ==========================================
    // 5. ЗБЕРЕЖЕННЯ РЕЗУЛЬТАТУ
    // ==========================================
    if (isPaperBook) {
      await db.db.run(`UPDATE Urls SET UrlType = 'book' WHERE Url = ?`, [url]);
      await db.db.run(`INSERT OR IGNORE INTO ${CONFIG.tableName} (Url, ISBN, ParsingDate) VALUES (?, ?, ?)`, 
        [url, isbn, new Date().toISOString()]);
      
      logLine("✅", `[${CONFIG.id}] Знайдено ISBN: ${isbn} -> ${url}`);
      return { status: 'book', isbn };
    } else {
      // Якщо ISBN є, але це не паперова книга (електронна, аудіо)
      await db.db.run(`UPDATE Urls SET UrlType = 'not_book' WHERE Url = ?`, [url]);
      logLine("🎧", `[${CONFIG.id}] Пропущено (Не паперова) -> ${url}`);
      return { status: 'not_book' };
    }

  } catch (err) {
    logLine("❌", `[${CONFIG.id}] Помилка: ${err.message} -> ${url}`);
    // Не ставимо error відразу, щоб можна було спробувати ще раз пізніше (можливо тимчасовий бан)
    return { status: 'error' };
  }
}

async function main() {
  logLine("🚀", `Запуск точкової перевірки (Checker): ${CONFIG.id}`);
  const db = new Database(CONFIG.dbName);
  await db.connect();

  const urlsToProcess = await db.db.all(`SELECT Url FROM Urls WHERE UrlType IS NULL LIMIT 20`);
  if (urlsToProcess.length === 0) {
    logLine("🟢", "Немає нових посилань.");
    await db.close(); return;
  }

  const { browser, createPage } = await launchPuppeteer(true, true); // Headless: false для тестування Yakaboo
  const page = await createPage();

  for (const { Url } of urlsToProcess) {
    await singleChecker(Url, page, db);
    // Для Yakaboo затримка має бути більшою
    await sleep(3000 + Math.random() * 3000); 
  }

  await page.close();
  await browser.close();
  await db.close();
  logLine("🏁", "Пакет завершено.");
}

if (process.argv[1] && fileURLToPath(import.meta.url).includes(process.argv[1])) {
  main();
}