// parsers/knigoland/checker.js (ESM)
// Швидко перевіряє Url, витягує ISBN та маркує UrlType.
// Специфіка: миттєве відсіювання електронних книг по URL, швидкий пошук в JSON-LD.

import { Database } from "@book-eco/shared/db.js";
import { launchPuppeteer } from "@book-eco/shared/browser.js";
import { normalizeIsbn13, logLine, sleep } from "@book-eco/shared/utils.js";
import * as cheerio from "cheerio";
import { fileURLToPath } from "url";

export const CONFIG = {
  id: "knigoland",
  dbName: "knigoland.sqlite",
  tableName: "knigolandBooks"
};

export async function singleChecker(url, page, db) {
  try {
    // ==========================================
    // 1. ШВИДКЕ ВІДСІЮВАННЯ ПО URL (без завантаження сторінки)
    // ==========================================
    const cleanUrl = url.replace(/\/$/, '').toLowerCase();
    if (cleanUrl.endsWith('e-book-item')) {
      await db.db.run(`UPDATE Urls SET UrlType = 'not_book' WHERE Url = ?`, [url]);
      logLine("🗑️", `[${CONFIG.id}] Пропущено (Електронна книга по URL) -> ${url}`);
      return { status: 'not_book' };
    }

    // ==========================================
    // 2. ЗАВАНТАЖЕННЯ СТОРІНКИ
    // ==========================================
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
    // 3. ПОШУК ISBN
    // ==========================================
    let rawIsbn = "";

    // 3.1 Пошук у прихованому JSON-LD (найшвидший і найточніший)
    $('script[type="application/ld+json"]').each((_, el) => {
      try {
        const jsonStr = $(el).html();
        // Шукаємо "isbn":"9786178412012"
        const match = jsonStr.match(/"isbn"\s*:\s*"([^"]+)"/i);
        if (match) {
          rawIsbn = match[1];
        }
      } catch (e) { }
    });

    // 3.2 Резервний пошук у верстці (якщо немає в JSON)
    if (!rawIsbn) {
      $('.flex.items-start').each((_, el) => {
        const text = $(el).text().toUpperCase();
        if (text.includes('ISBN')) {
          // Шукаємо значення у блоці з фіксованою шириною
          const value = $(el).find('.whitespace-wrap').text().trim();
          if (value) rawIsbn = value;
        }
      });
    }

    const isbn = normalizeIsbn13(rawIsbn);

    // ==========================================
    // 4. РЕЗУЛЬТАТ
    // ==========================================
    if (isbn) {
      await db.db.run(`UPDATE Urls SET UrlType = 'book' WHERE Url = ?`, [url]);
      await db.db.run(`INSERT OR IGNORE INTO ${CONFIG.tableName} (Url, ISBN, ParsingDate) VALUES (?, ?, ?)`, 
        [url, isbn, new Date().toISOString()]);
      logLine("✅", `[${CONFIG.id}] Знайдено ISBN: ${isbn} -> ${url}`);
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
    await sleep(1000); 
  }

  await page.close();
  await browser.close();
  await db.close();
  logLine("🏁", "Пакет завершено.");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}