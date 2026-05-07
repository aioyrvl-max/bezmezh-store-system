// parsers/book-ye/checker.js (ESM)
// Швидко перевіряє Url, витягує ISBN та маркує UrlType.
// Додано сувору перевірку на тип товару: тільки "Паперова книга".

import { Database } from "@book-eco/shared/db.js";
import { launchPuppeteer } from "@book-eco/shared/browser.js";
import { normalizeIsbn13, logLine, sleep } from "@book-eco/shared/utils.js";
import * as cheerio from "cheerio";
import { fileURLToPath } from "url";

export const CONFIG = {
  id: "book-ye",
  dbName: "book-ye.sqlite",
  tableName: "bookYeBooks"
};

export async function singleChecker(url, page, db) {
  try {
    // 1. ШВИДКЕ ВІДСІЮВАННЯ ПО URL (без завантаження сторінки)
    if (url.includes('book-ye.com.ua/elektronni-knyhy/')) {
      await db.db.run(`UPDATE Urls SET UrlType = 'not_book' WHERE Url = ?`, [url]);
      logLine("🎧", `[${CONFIG.id}] Пропущено (Електронна книга по URL) -> ${url}`);
      return { status: 'not_book' };
    }

    // 2. ЗАВАНТАЖЕННЯ СТОРІНКИ (тільки для тих, що пройшли фільтр)
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    const status = response ? response.status() : 0;

    if (status >= 400) {
      await db.db.run(`UPDATE Urls SET UrlType = 'error' WHERE Url = ?`, [url]);
      logLine("⚠️", `[${CONFIG.id}] HTTP ${status} -> ${url}`);
      return { status: 'error' };
    }

    let html = await page.content();

    // Обхід Cloudflare, якщо натрапили на нього
    if (html.toLowerCase().includes("just a moment") || html.toLowerCase().includes("cf-challenge")) {
       logLine("🛡️", `[${CONFIG.id}] Захист Cloudflare. Чекаємо 5 сек...`);
       await sleep(5000);
       html = await page.content();
    }

    const $ = cheerio.load(html);

    const title = $('title').text().toLowerCase();
    if (title.includes('не знайдено') || title.includes('404')) {
       await db.db.run(`UPDATE Urls SET UrlType = 'error' WHERE Url = ?`, [url]);
       logLine("⚠️", `[${CONFIG.id}] Сторінка не існує -> ${url}`);
       return { status: 'error' };
    }

    // НОВА ПЕРЕВІРКА: Тільки паперові книги
    const prodType = $('.prod_type').text().toLowerCase();
    if (!prodType.includes('паперова книга')) {
      await db.db.run(`UPDATE Urls SET UrlType = 'not_book' WHERE Url = ?`, [url]);
      logLine("🗑️", `[${CONFIG.id}] Пропущено (Не паперова книга) -> ${url}`);
      return { status: 'not_book' };
    }

    let rawIsbn = "";
    
    // Пошук згідно старого скрипта book-ye
    $('table.additional-attributes tr').each((i, el) => {
      const label = $(el).find('th').text().trim().toUpperCase();
      if (label.includes('ISBN')) {
        rawIsbn = $(el).find('td').text().trim();
      }
    });

    // Резервний пошук в JSON-LD
    if (!rawIsbn) {
      $('script[type="application/ld+json"]').each((_, el) => {
        try {
          const jsonStr = $(el).html();
          if (jsonStr.toLowerCase().includes('isbn')) {
            const match = jsonStr.match(/"isbn"\s*:\s*"([^"]+)"/i);
            if (match) rawIsbn = match[1];
          }
        } catch (e) { }
      });
    }

    const isbn = normalizeIsbn13(rawIsbn);

    if (isbn) {
      await db.db.run(`UPDATE Urls SET UrlType = 'book' WHERE Url = ?`, [url]);
      await db.db.run(`INSERT OR IGNORE INTO ${CONFIG.tableName} (Url, ISBN, ParsingDate) VALUES (?, ?, ?)`, 
        [url, isbn, new Date().toISOString()]);
      logLine("📖", `[${CONFIG.id}] Знайдено ISBN: ${isbn} -> ${url}`);
      return { status: 'book', isbn };
    } else {
      await db.db.run(`UPDATE Urls SET UrlType = 'not_book' WHERE Url = ?`, [url]);
      logLine("🗑️", `[${CONFIG.id}] Пропущено (Немає ISBN) -> ${url}`);
      return { status: 'not_book' };
    }

  } catch (err) {
    logLine("❌", `[${CONFIG.id}] Помилка: ${err.message} -> ${url}`);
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
    logLine("🟢", "Немає нових посилань для перевірки.");
    await db.close(); return;
  }

  logLine("🔄", `Взято в роботу посилань: ${urlsToProcess.length}`);
  const { browser, createPage } = await launchPuppeteer(true, true);
  const page = await createPage();

  for (const { Url } of urlsToProcess) {
    await singleChecker(Url, page, db);
    await sleep(1500); // Для Book-ye пауза трохи більша через Cloudflare
  }

  await page.close();
  await browser.close();
  await db.close();
  logLine("🏁", "Пакет завершено.");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}