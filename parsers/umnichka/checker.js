// parsers/umnichka/checker.js (ESM)
// Швидко перевіряє Url, витягує ISBN та маркує UrlType для Umnichka.

import { Database } from "@book-eco/shared/db.js";
import { launchPuppeteer } from "@book-eco/shared/browser.js";
import { normalizeIsbn13, logLine, sleep } from "@book-eco/shared/utils.js";
import * as cheerio from "cheerio";
import { fileURLToPath } from "url";

export const CONFIG = {
  id: "umnichka",
  dbName: "umnichka.sqlite",
  tableName: "umnichkaBooks"
};

/**
 * Основна функція перевірки одного посилання
 */
export async function singleChecker(url, page, db) {
  try {
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    const status = response ? response.status() : 0;

    // 1. ПЕРЕВІРКА НА СЕРВЕРНІ ПОМИЛКИ
    if (status >= 400) {
      await db.db.run(`UPDATE Urls SET UrlType = 'error' WHERE Url = ?`, [url]);
      logLine("⚠️", `[${CONFIG.id}] HTTP ${status} -> ${url}`);
      return { status: 'error' };
    }

    const html = await page.content();
    const $ = cheerio.load(html);

    // 2. ПЕРЕВІРКА НА "М'ЯКУ" 404
    const title = $('title').text().toLowerCase();
    if (title.includes('не знайдено') || title.includes('404')) {
       await db.db.run(`UPDATE Urls SET UrlType = 'error' WHERE Url = ?`, [url]);
       logLine("⚠️", `[${CONFIG.id}] Сторінка не існує -> ${url}`);
       return { status: 'error' };
    }

    let rawIsbn = "";

    // 3. ПОШУК ISBN (три рівні перевірки)

    // 3.1 Пошук у JSON-LD за ключем "sku"
    $('script[type="application/ld+json"]').each((_, el) => {
      try {
        const jsonContent = $(el).html();
        const json = JSON.parse(jsonContent);
        
        // SKU часто містить ISBN на цій платформі
        if (json.sku) {
          rawIsbn = String(json.sku);
        } else if (Array.isArray(json)) {
          const product = json.find(item => item['@type'] === 'Product' || item.sku);
          if (product && product.sku) rawIsbn = String(product.sku);
        } else if (json['@graph']) {
          const product = json['@graph'].find(item => item.sku);
          if (product && product.sku) rawIsbn = String(product.sku);
        }
      } catch (e) { }
    });

    // 3.2 Пошук у специфічному тезі li (Код товару)
    if (!rawIsbn || !normalizeIsbn13(rawIsbn)) {
      const codeSpan = $('span[data-qaid="product_code"]');
      if (codeSpan.length > 0) {
        rawIsbn = codeSpan.text().trim() || codeSpan.attr('title') || "";
      }
    }

    // 3.3 Пошук у таблиці характеристик (враховуючи дефіси)
    if (!rawIsbn || !normalizeIsbn13(rawIsbn)) {
      $('tr[data-qaid="attribute_item"]').each((_, el) => {
        const name = $(el).find('[data-qaid="attribute_name"]').text().trim().toUpperCase();
        if (name.includes('ISBN')) {
          rawIsbn = $(el).find('[data-qaid="attribute_value"]').text().trim();
        }
      });
    }

    const isbn = normalizeIsbn13(rawIsbn);

    // 4. ОБРОБКА РЕЗУЛЬТАТУ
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