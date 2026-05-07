// parsers/mybookshelf/checker.js (ESM)
// Швидко перевіряє Url, витягує ISBN та маркує UrlType для MyBookshelf.

import { Database } from "@book-eco/shared/db.js";
import { launchPuppeteer } from "@book-eco/shared/browser.js";
import { normalizeIsbn13, logLine, sleep } from "@book-eco/shared/utils.js";
import * as cheerio from "cheerio";
import { fileURLToPath } from "url";

export const CONFIG = {
  id: "mybookshelf",
  dbName: "mybookshelf.sqlite",
  tableName: "mybookshelfBooks"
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

    // 3. ПОШУК ISBN (Код товару)
    
    // Варіант 1: <div class="code">...<span>ISBN</span></div>
    $('.code').each((_, el) => {
      const caption = $(el).find('.caption').text().trim();
      if (caption.includes('Код товару:')) {
        rawIsbn = $(el).find('span').text().trim();
      }
    });

    // Варіант 2: <li><span>Код товару:</span><span>ISBN</span></li>
    if (!rawIsbn) {
      $('li').each((_, el) => {
        const spans = $(el).find('span');
        if (spans.length >= 2) {
          const label = $(spans[0]).text().trim();
          if (label.includes('Код товару:')) {
            rawIsbn = $(spans[1]).text().trim();
          }
        }
      });
    }

    // Резервний варіант: JSON-LD (якщо є)
    if (!rawIsbn) {
      $('script[type="application/ld+json"]').each((_, el) => {
        try {
          const json = JSON.parse($(el).html());
          if (json.isbn) rawIsbn = json.isbn;
          else if (json['@graph']) {
            const product = json['@graph'].find(item => item['@type'] === 'Product');
            if (product && product.isbn) rawIsbn = product.isbn;
          }
        } catch (e) {}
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
      logLine("🗑️", `[${CONFIG.id}] Пропущено (Не книга/немає коду) -> ${url}`);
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