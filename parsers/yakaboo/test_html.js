// parsers/yakaboo/test_html.js (ESM)
// Скрипт витягує дані напряму з пам'яті браузера (window), обходячи парсинг HTML.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchPuppeteer } from "../../shared/browser.js";
import { logLine } from "../../shared/utils.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  logLine("🚀", "Запуск тестового скрипта (Витягування з пам'яті браузера)...");
  
  const { browser, createPage } = await launchPuppeteer(false, true);
  const page = await createPage();

  const url = "https://www.yakaboo.ua/ua/mi-povertaemos-dodomu.html";
  logLine("📥", `Відкриваємо сторінку: ${url}`);

  try {
    await new Promise((r) => setTimeout(r, 1500));

    await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });

    logLine("🔍", "Запитуємо об'єкт State безпосередньо з пам'яті сторінки (window)...");

    // МАГІЯ: Виконуємо код всередині відкритого браузера і забираємо об'єкт!
    const stateData = await page.evaluate(() => {
      // На Yakaboo він може бути в __INITIAL_STATE__ або __NUXT__
      return window.__INITIAL_STATE__ || window.__NUXT__ || null;
    });

    if (stateData) {
      logLine("✅", "Дані успішно витягнуто з пам'яті!");
      
      const outputPath = path.join(__dirname, "yakaboo_state.json");
      fs.writeFileSync(outputPath, JSON.stringify(stateData, null, 2), "utf8");

      logLine("🎉", "УСПІХ! Всі дані збережено у файл:");
      logLine("📄", outputPath);
      
      // Перевіряємо, чи є там об'єкт продукту
      if (stateData.product) {
        logLine("📊", `Назва: ${stateData.product.name}`);
        logLine("💰", `Ціна: ${stateData.product.price}`);
        logLine("📸", `Фото (головне): ${stateData.product.image}`);
      }
    } else {
      logLine("⚠️", "Змінну window.__INITIAL_STATE__ не знайдено в пам'яті сторінки.");
    }

  } catch (err) {
    logLine("❌", `Помилка: ${err.message}`);
  } finally {
    await page.close();
    await browser.close();
    logLine("🏁", "Браузер закрито.");
  }
}

main();