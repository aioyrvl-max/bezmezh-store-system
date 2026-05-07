// parsers/umnichka/test_html.js (ESM)
// Скрипт для збереження сирого та відрендереного HTML зі сторінки Umnichka.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchPuppeteer } from "../../shared/browser.js";
import { logLine } from "../../shared/utils.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  logLine("🚀", "Запуск тестового скрипта Umnichka...");
  
  // Запускаємо браузер у видимому режимі (headless: false)
  const { browser, createPage } = await launchPuppeteer(false, true);
  const page = await createPage();

  const url = "https://umnichka.com/ua/p2892685402-kniga-zima-tismenitse.html";
  logLine("📥", `Відкриваємо: ${url}`);

  try {
    const response = await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });

    logLine("🔍", "Зберігаємо СИРИЙ HTML (відповідь сервера)...");
    const rawHtml = await response.text();
    fs.writeFileSync(path.join(__dirname, "umnichka_raw.html"), rawHtml, "utf8");

    logLine("⏳", "Чекаємо рендеру сторінки (h1, основний контент)...");
    // Чекаємо завантаження h1 (є на всіх сторінках товарів)
    await page.waitForSelector('h1', { timeout: 15000 }).catch(() => {});
    
    // Даємо час додатковим скриптам (галереї, лічильники) відпрацювати
    await new Promise(r => setTimeout(r, 2500));

    logLine("🔍", "Зберігаємо ВІДРЕНДЕРЕНИЙ HTML (DOM)...");
    const domHtml = await page.content();
    fs.writeFileSync(path.join(__dirname, "umnichka_dom.html"), domHtml, "utf8");

    logLine("✅", "Файли успішно збережено у папку parsers/umnichka/ !");

  } catch (err) {
    logLine("❌", `Помилка: ${err.message}`);
  } finally {
    await page.close();
    await browser.close();
  }
}

main();