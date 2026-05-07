// parsers/book-ua/checker.js (ESM)
// Швидко перевіряє Url, витягує ISBN та маркує UrlType.
// Виправлено: використано відносні шляхи для стабільної роботи та правильний тип файлу.

import { Database } from "../../shared/db.js";
import { launchPuppeteer } from "../../shared/browser.js";
import { normalizeIsbn13, logLine, sleep } from "../../shared/utils.js";
import * as cheerio from "cheerio";
import { fileURLToPath } from "node:url";

export const CONFIG = {
  id: "book-ua",
  dbName: "book-ua.sqlite",
  tableName: "bookUaBooks"
};

export async function singleChecker(url, page, db) {
  try {
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    const status = response ? response.status() : 0;

    if (status >= 400) {
      await db.db.run(`UPDATE Urls SET UrlType = 'error' WHERE Url = ?`, [url]);
      logLine("⚠️", `[${CONFIG.id}] HTTP ${status} -> ${url}`);
      return { status: 'error' };
    }

    let html = await page.content();
    const $ = cheerio.load(html);

    const title = $('title').text().toLowerCase();
    if (title.includes('не знайдено') || title.includes('404')) {
       await db.db.run(`UPDATE Urls SET UrlType = 'error' WHERE Url = ?`, [url]);
       logLine("⚠️", `[${CONFIG.id}] Сторінка не існує -> ${url}`);
       return { status: 'error' };
    }

    // ==========================================
    // 1. СПОЧАТКУ ШУКАЄМО ISBN
    // ==========================================
    let rawIsbn = "";

    // 1.1 Пошук у характеристиках (ISBN або Штрихкод)
    $('.product-features__item').each((_, el) => {
      const label = $(el).find('.product-features__label').text().trim().toUpperCase();
      if (label.includes('ISBN') || label.includes('ШТРИХКОД')) {
        rawIsbn = $(el).find('.product-features__value').text().trim();
      }
    });

    // 1.2 Пошук у Nuxt JSON State (якщо в DOM немає, він часто є в скриптах)
    if (!rawIsbn) {
      $('script').each((_, el) => {
        const content = $(el).html();
        if (content.includes('ISBN')) {
          const match = content.match(/"ISBN"\s*,\s*"(\d{10,13})"/i);
          if (match) rawIsbn = match[1];
        }
      });
    }

    const isbn = normalizeIsbn13(rawIsbn);

    if (!isbn) {
      await db.db.run(`UPDATE Urls SET UrlType = 'not_book' WHERE Url = ?`, [url]);
      logLine("🗑️", `[${CONFIG.id}] Відхилено: ISBN не знайдено -> ${url}`);
      return { status: 'not_book' };
    }

    // ==========================================
    // 2. ПЕРЕВІРКА ПАПЕРОВОГО ФОРМАТУ
    // ==========================================
    let isPaperBook = false;

    const formatText = $('.product-format__text').text().toLowerCase();
    if (formatText.includes('паперова')) {
      isPaperBook = true;
    }

    if (!isPaperBook) {
      const hasPaperIcon = $('use[href*="format-paper"]').length > 0;
      if (hasPaperIcon) isPaperBook = true;
    }

    if (!isPaperBook) {
      $('.product-features__item').each((_, el) => {
        const label = $(el).find('.product-features__label').text().trim().toLowerCase();
        if (label.includes('формат')) {
          const val = $(el).find('.product-features__value').text().toLowerCase();
          if (val.includes('паперова')) isPaperBook = true;
        }
      });
    }

    if (!isPaperBook) {
      await db.db.run(`UPDATE Urls SET UrlType = 'not_book' WHERE Url = ?`, [url]);
      logLine("🗑️", `[${CONFIG.id}] Відхилено: Не паперовий формат -> ${url}`);
      return { status: 'not_book' };
    }

    // ==========================================
    // 3. УСПІХ - ЗБЕРІГАЄМО
    // ==========================================
    await db.db.run(`UPDATE Urls SET UrlType = 'book' WHERE Url = ?`, [url]);
    await db.db.run(`INSERT OR IGNORE INTO ${CONFIG.tableName} (Url, ISBN, ParsingDate) VALUES (?, ?, ?)`, 
      [url, isbn, new Date().toISOString()]);
    
    logLine("✅", `[${CONFIG.id}] Знайдено КНИГУ: ${isbn} -> ${url}`);
    return { status: 'book', isbn };

  } catch (err) {
    logLine("❌", `[${CONFIG.id}] Критична помилка: ${err.message} -> ${url}`);
    await db.db.run(`UPDATE Urls SET UrlType = 'error' WHERE Url = ?`, [url]);
    return { status: 'error' };
  }
}

async function main() {
  logLine("🚀", `Запуск точкової перевірки (Checker): ${CONFIG.id}`);
  const db = new Database(CONFIG.dbName);
  await db.connect();

  const urlsToProcess = await db.db.all(`SELECT Url FROM Urls WHERE UrlType IS NULL LIMIT 50`);
  if (urlsToProcess.length === 0) {
    logLine("🟢", "Немає нових посилань.");
    await db.close(); return;
  }

  const { browser, createPage } = await launchPuppeteer(true, true);
  const page = await createPage();

  for (const { Url } of urlsToProcess) {
    await singleChecker(Url, page, db);
    await sleep(1000); 
  }

  await page.close();
  await browser.close();
  await db.close();
  logLine("🏁", "Готово.");
}

// Запуск при прямому виклику
if (process.argv[1] && fileURLToPath(import.meta.url).includes(process.argv[1])) {
  main();
}