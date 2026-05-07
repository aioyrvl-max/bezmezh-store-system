// parsers/mbooks/checker.js (ESM)
// Швидко перевіряє Url, витягує ISBN та маркує UrlType.
// Адаптовано під модульну архітектуру (експортує singleChecker).

import { Database } from "@book-eco/shared/db.js";
import { launchPuppeteer } from "@book-eco/shared/browser.js";
import { normalizeIsbn13, logLine, sleep } from "@book-eco/shared/utils.js";
import * as cheerio from "cheerio";
import { fileURLToPath } from "url";

export const CONFIG = {
  id: "mbooks",
  dbName: "mbooks.sqlite",
  tableName: "mbooksBooks"
};

/**
 * Перевіряє одне посилання. Може викликатись як локально, так і з глобального чекера.
 */
export async function singleChecker(url, page, db) {
  try {
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    const status = response ? response.status() : 0;

    if (status >= 400) {
      await db.db.run(`UPDATE Urls SET UrlType = 'error' WHERE Url = ?`, [url]);
      logLine("⚠️", `[${CONFIG.id}] HTTP ${status} -> ${url}`);
      return { status: 'error' };
    }

    const html = await page.content();
    const $ = cheerio.load(html);

    const title = $('title').text().toLowerCase();
    if (title.includes('не знайдено') || title.includes('404')) {
       await db.db.run(`UPDATE Urls SET UrlType = 'error' WHERE Url = ?`, [url]);
       logLine("⚠️", `[${CONFIG.id}] Сторінка не існує -> ${url}`);
       return { status: 'error' };
    }

    let rawIsbn = "";
    
    // 1. Пошук ISBN у Tailwind-дизайні
    $('.grid.grid-cols-2').each((_, el) => {
      const label = $(el).find('div').eq(0).text().toUpperCase();
      if (label.includes('ISBN')) {
        rawIsbn = $(el).find('div').eq(1).text();
      }
    });

    // 2. Пошук ISBN у внутрішньому JSON
    if (!rawIsbn) {
      const charRegex = /"attribute_label":"(.*?)","label":"(.*?)"/g;
      let match;
      while ((match = charRegex.exec(html)) !== null) {
        if (match[1].toUpperCase().includes("ISBN")) {
          rawIsbn = match[2];
          break;
        }
      }
    }

    const isbn = normalizeIsbn13(rawIsbn);

    if (isbn) {
      await db.db.run(`UPDATE Urls SET UrlType = 'book' WHERE Url = ?`, [url]);
      await db.db.run(`INSERT OR IGNORE INTO ${CONFIG.tableName} (Url, ISBN, ParsingDate) VALUES (?, ?, ?)`, 
        [url, isbn, new Date().toISOString()]);
      logLine("✅", `[${CONFIG.id}] Знайдено ISBN: ${isbn} -> ${url}`);
      return { status: 'book', isbn };
    } else {
      await db.db.run(`UPDATE Urls SET UrlType = 'not_book' WHERE Url = ?`, [url]);
      logLine("🗑️", `[${CONFIG.id}] Пропущено -> ${url}`);
      return { status: 'not_book' };
    }

  } catch (err) {
    logLine("❌", `[${CONFIG.id}] Помилка: ${err.message} -> ${url}`);
    await db.db.run(`UPDATE Urls SET UrlType = 'error' WHERE Url = ?`, [url]);
    return { status: 'error' };
  }
}

// Запуск точкового чекера тільки для цього донора
async function main() {
  logLine("🚀", `Запуск точкової перевірки (Checker): ${CONFIG.id}`);
  const db = new Database(CONFIG.dbName);
  await db.connect();

  const urlsToProcess = await db.db.all(`SELECT Url FROM Urls WHERE UrlType IS NULL LIMIT 50`);
  
  if (urlsToProcess.length === 0) {
    logLine("🟢", "Немає нових посилань для перевірки.");
    await db.close();
    return;
  }

  logLine("🔄", `Взято в роботу посилань: ${urlsToProcess.length}`);
  const { browser, createPage } = await launchPuppeteer(true, true);
  const page = await createPage();

  for (const { Url } of urlsToProcess) {
    await singleChecker(Url, page, db);
    await sleep(1000); // Пауза між запитами
  }

  await page.close();
  await browser.close();
  await db.close();
  logLine("🏁", "Пакет завершено.");
}

// Якщо файл запущено напряму (node checker.js), а не імпортовано
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}