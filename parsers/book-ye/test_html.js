// parsers/book-ye/test_html.js (ESM)
// Скрипт для збереження сирого та відрендереного HTML зі сторінки Book-ye.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchPuppeteer } from "../../shared/browser.js";
import { logLine } from "../../shared/utils.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  logLine("🚀", "Запуск тестового скрипта Book-ye...");
  
  const { browser, createPage } = await launchPuppeteer(false, true);
  const page = await createPage();

  const url = "https://book-ye.com.ua/hudozhnja-literatura/poezija/suchasna-ukrayinska-poeziya/zhyttya-mariyi/";
  logLine("📥", `Відкриваємо: ${url}`);

  try {
    const response = await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });

    logLine("🔍", "Зберігаємо СИРИЙ HTML (відповідь сервера)...");
    const rawHtml = await response.text();
    fs.writeFileSync(path.join(__dirname, "book_ye_raw.html"), rawHtml, "utf8");

    logLine("⏳", "Чекаємо рендеру сторінки...");
    await page.waitForSelector('.breadcrumbs .items .category a, h1, [id^="product-price-"]', { timeout: 15000 }).catch(() => {});
    
    // Даємо час скриптам Fotorama (галерея Book-ye) відпрацювати
    await new Promise(r => setTimeout(r, 2000));

    logLine("🔍", "Зберігаємо ВІДРЕНДЕРЕНИЙ HTML (DOM)...");
    const domHtml = await page.content();
    fs.writeFileSync(path.join(__dirname, "book_ye_dom.html"), domHtml, "utf8");

    logLine("✅", "Файли успішно збережено у папку parsers/book-ye/ !");

  } catch (err) {
    logLine("❌", `Помилка: ${err.message}`);
  } finally {
    await page.close();
    await browser.close();
  }
}

main();