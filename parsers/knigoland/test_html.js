// parsers/knigoland/test_html.js (ESM)
// Скрипт для збереження сирого та відрендереного HTML зі сторінки Knigoland.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchPuppeteer } from "../../shared/browser.js";
import { logLine } from "../../shared/utils.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  logLine("🚀", "Запуск тестового скрипта Knigoland...");
  
  // Запускаємо браузер у видимому режимі (headless: false) для контролю візуального завантаження
  const { browser, createPage } = await launchPuppeteer(false, true);
  const page = await createPage();

  const url = "https://knigoland.com.ua/shkola-dobra-i-zla-kniga-1-item";
  logLine("📥", `Відкриваємо: ${url}`);

  try {
    const response = await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });

    logLine("🔍", "Зберігаємо СИРИЙ HTML (відповідь сервера)...");
    const rawHtml = await response.text();
    fs.writeFileSync(path.join(__dirname, "knigoland_raw.html"), rawHtml, "utf8");

    logLine("⏳", "Чекаємо рендеру сторінки (h1, основний контент)...");
    // Чекаємо завантаження h1 (він є на будь-якій сторінці товару)
    await page.waitForSelector('h1', { timeout: 15000 }).catch(() => {});
    
    // Даємо час додатковим скриптам сайту відпрацювати (галерея, Vue/React-гідратація тощо)
    await new Promise(r => setTimeout(r, 2500));

    logLine("🔍", "Зберігаємо ВІДРЕНДЕРЕНИЙ HTML (DOM)...");
    const domHtml = await page.content();
    fs.writeFileSync(path.join(__dirname, "knigoland_dom.html"), domHtml, "utf8");

    logLine("✅", "Файли успішно збережено у папку parsers/knigoland/ !");

  } catch (err) {
    logLine("❌", `Помилка: ${err.message}`);
  } finally {
    await page.close();
    await browser.close();
  }
}

main();