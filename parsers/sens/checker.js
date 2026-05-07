// parsers/sens/checker.js (ESM)
// Швидко перевіряє Url, витягує ISBN та маркує UrlType.

import { Database } from "@book-eco/shared/db.js";
import { launchPuppeteer } from "@book-eco/shared/browser.js";
import { normalizeIsbn13, logLine, sleep } from "@book-eco/shared/utils.js";
import * as cheerio from "cheerio";
import { fileURLToPath } from "url";

export const CONFIG = {
  id: "sens",
  dbName: "sens.sqlite",
  tableName: "sensBooks"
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

    const html = await page.content();
    const $ = cheerio.load(html);

    const title = $('title').text().toLowerCase();
    if (title.includes('не знайдено') || title.includes('404')) {
       await db.db.run(`UPDATE Urls SET UrlType = 'error' WHERE Url = ?`, [url]);
       logLine("⚠️", `[${CONFIG.id}] Сторінка не існує -> ${url}`);
       return { status: 'error' };
    }

    let rawIsbn = "";

    // 1. Метатег
    const gtinMeta = $('meta[itemprop="gtin"]').attr('content');
    if (gtinMeta) rawIsbn = gtinMeta.trim();

    // 2. Таблиця характеристик
    if (!rawIsbn || !normalizeIsbn13(rawIsbn)) {
      $('.product-features__row, .features__row, .characteristics__item, tr, li').each((_, el) => {
        const label = $(el).find('th, .product-features__cell--h, .label, div').first().text().trim().toUpperCase();
        if (label.includes('ISBN') || label.includes('ШТРИХКОД')) {
          rawIsbn = $(el).find('td, .product-features__cell:not(.product-features__cell--h), .value, div').last().text().trim();
        }
      });
    }

    // 3. Прихований JSON-LD
    if (!rawIsbn || !normalizeIsbn13(rawIsbn)) {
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