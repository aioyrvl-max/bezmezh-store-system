// parsers/alpacabooks/checker.js (ESM)
// Швидко перевіряє Url, витягує ISBN та маркує UrlType.
// Специфіка: Спершу шукає ISBN (з URL або коду), і тільки якщо знайшов - перевіряє матеріал (Папір або Офсет).

import { Database } from "@book-eco/shared/db.js";
import { launchPuppeteer } from "@book-eco/shared/browser.js";
import { normalizeIsbn13, logLine, sleep } from "@book-eco/shared/utils.js";
import * as cheerio from "cheerio";
import { fileURLToPath } from "url";

export const CONFIG = {
  id: "alpacabooks",
  dbName: "alpacabooks.sqlite",
  tableName: "alpacabooksBooks"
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
    
    // 1.1 Пошук ISBN прямо в URL (між двома останніми дефісами перед ID)
    // Приклад: ...-9786177544875-512298/
    const urlMatch = url.match(/-(\d{13})-\d+\/?$/);
    if (urlMatch) {
      rawIsbn = urlMatch[1];
    }

    // 1.2 Резервний пошук в таблиці характеристик
    if (!rawIsbn) {
      $('.woocommerce-product-attributes-item').each((i, el) => {
        const label = $(el).find('th').text().trim().toUpperCase();
        if (label.includes('ISBN')) {
          rawIsbn = $(el).find('td').text().trim();
        }
      });
    }

    // 1.3 Резервний пошук в JSON-LD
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

    // Якщо ISBN взагалі немає - це не книга, одразу відкидаємо
    if (!isbn) {
      await db.db.run(`UPDATE Urls SET UrlType = 'not_book' WHERE Url = ?`, [url]);
      logLine("🗑️", `[${CONFIG.id}] Пропущено (Немає ISBN) -> ${url}`);
      return { status: 'not_book' };
    }

    // ==========================================
    // 2. ЯКЩО Є ISBN, ПЕРЕВІРЯЄМО МАТЕРІАЛ
    // ==========================================
    const materialRow = $('.woocommerce-product-attributes-item--attribute_pa_material');
    if (materialRow.length > 0) {
      const materialText = materialRow.find('.woocommerce-product-attributes-item__value').text().toLowerCase();
      // Перевіряємо наявність "папір" АБО "офсет"
      if (!materialText.includes('папір') && !materialText.includes('картон') && !materialText.includes('офсет')) {
        await db.db.run(`UPDATE Urls SET UrlType = 'not_book' WHERE Url = ?`, [url]);
        logLine("🗑️", `[${CONFIG.id}] Пропущено (Матеріал не Папір/Офсет) -> ${url}`);
        return { status: 'not_book' };
      }
    } else {
      // Резервна перевірка: якщо немає специфічного класу
      let hasNonPaper = false;
      $('.woocommerce-product-attributes-item').each((_, el) => {
        const label = $(el).find('th').text().toLowerCase();
        const value = $(el).find('td').text().toLowerCase();
        if (label.includes('матеріал') && !value.includes('папір') && !value.includes('картон') && !value.includes('офсет')) {
          hasNonPaper = true;
        }
      });
      if (hasNonPaper) {
        await db.db.run(`UPDATE Urls SET UrlType = 'not_book' WHERE Url = ?`, [url]);
        logLine("🗑️", `[${CONFIG.id}] Пропущено (Матеріал не Папір/Офсет) -> ${url}`);
        return { status: 'not_book' };
      }
    }

    // ==========================================
    // 3. ЗБЕРІГАЄМО КНИГУ
    // ==========================================
    await db.db.run(`UPDATE Urls SET UrlType = 'book' WHERE Url = ?`, [url]);
    await db.db.run(`INSERT OR IGNORE INTO ${CONFIG.tableName} (Url, ISBN, ParsingDate) VALUES (?, ?, ?)`, 
      [url, isbn, new Date().toISOString()]);
    logLine("✅", `[${CONFIG.id}] Знайдено ISBN: ${isbn} -> ${url}`);
    
    return { status: 'book', isbn };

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