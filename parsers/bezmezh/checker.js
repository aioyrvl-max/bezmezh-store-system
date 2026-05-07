// parsers/bezmezh/checker.js (ESM)
// Швидко перевіряє Url, витягує ISBN та маркує UrlType для власного магазину.

import { Database } from "../../shared/db.js";
import { launchPuppeteer } from "../../shared/browser.js";
import { normalizeIsbn13, logLine, sleep } from "../../shared/utils.js";
import * as cheerio from "cheerio";
import { fileURLToPath } from "node:url";

export const CONFIG = {
  id: "bezmezh",
  dbName: "bezmezh.sqlite",
  tableName: "bezmezhBooks"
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

    let rawIsbn = "";

    // ==========================================
    // 1. ПОШУК ISBN (Код товару / Штрихкод)
    // ==========================================
    
    // Варіант 1: Стандартний список характеристик
    $('dl.product-info__list').each((_, el) => {
      $(el).find('dt').each((i, dt) => {
        const term = $(dt).text().trim().toUpperCase();
        if (term.includes('ISBN')) {
          rawIsbn = $(dt).next('dd').text().trim();
        }
      });
    });

    // Варіант 2: Кастомний текстовий блок (customtext)
    if (!rawIsbn || !normalizeIsbn13(rawIsbn)) {
      $('dl.customtext__product-info__list').each((_, el) => {
        $(el).find('dt').each((i, dt) => {
          const term = $(dt).text().trim().toUpperCase();
          if (term.includes('ISBN')) {
            rawIsbn = $(dt).next('dd').text().trim();
          }
        });
      });
    }

    // Резервний варіант: JSON-LD
    if (!rawIsbn || !normalizeIsbn13(rawIsbn)) {
      $('script[type="application/ld+json"]').each((_, el) => {
        try {
          const json = JSON.parse($(el).html());
          if (json.isbn) rawIsbn = json.isbn;
          else if (Array.isArray(json)) {
            const prod = json.find(j => j.isbn || j['@type'] === 'Product');
            if (prod && prod.isbn) rawIsbn = prod.isbn;
          }
        } catch (e) { }
      });
    }

    const isbn = normalizeIsbn13(rawIsbn);

    // ==========================================
    // 2. ОБРОБКА РЕЗУЛЬТАТУ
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
  logLine("🏁", "Пакет завершено.");
}

if (process.argv[1] && fileURLToPath(import.meta.url).includes(process.argv[1])) {
  main();
}