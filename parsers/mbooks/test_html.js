// parsers/mbooks/test_html.js (ESM)
// Скрипт для збереження сирого та відрендереного HTML зі сторінки Mbooks.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchPuppeteer } from "../../shared/browser.js";
import { logLine } from "../../shared/utils.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  logLine("🚀", "Запуск тестового скрипта Mbooks...");
  
  // Запускаємо браузер у видимому режимі (headless: false) для контролю
  const { browser, createPage } = await launchPuppeteer(false, true);
  const page = await createPage();

  const url = "https://mbooks.com.ua/book/243893-ivan-drach-vyishov-z-radio-chornyi-lev/";
  logLine("📥", `Відкриваємо: ${url}`);

  try {
    const response = await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });

    logLine("🔍", "Зберігаємо СИРИЙ HTML (відповідь сервера)...");
    const rawHtml = await response.text();
    fs.writeFileSync(path.join(__dirname, "mbooks_raw.html"), rawHtml, "utf8");

    logLine("⏳", "Чекаємо рендеру сторінки (ціна, характеристики, h1)...");
    await page.waitForSelector('.product-features__row, h1, .product-price__item', { timeout: 15000 }).catch(() => {});
    
    // Даємо час додатковим скриптам (наприклад, галереї чи підвантаженню уривків) відпрацювати
    await new Promise(r => setTimeout(r, 2000));

    logLine("🔍", "Зберігаємо ВІДРЕНДЕРЕНИЙ HTML (DOM)...");
    const domHtml = await page.content();
    fs.writeFileSync(path.join(__dirname, "mbooks_dom.html"), domHtml, "utf8");

    logLine("✅", "Файли успішно збережено у папку parsers/mbooks/ !");

  } catch (err) {
    logLine("❌", `Помилка: ${err.message}`);
  } finally {
    await page.close();
    await browser.close();
  }
}

main();