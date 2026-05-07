// scripts/global_checker.js (ESM)
// Розумний Глобальний Карусельний Checker.
// Виправлено: радикальне усунення помилок PID та очищення тимчасових файлів БД.
// Додано: Вивід зведеної статистики (залишок посилань) кожні 10 циклів.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Database } from "../shared/db.js";
import { launchPuppeteer } from "../shared/browser.js";
import { logLine, sleep } from "../shared/utils.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "../");
const DATA_DIR = path.resolve(ROOT_DIR, "data");

const MIN_DELAY_PER_DONOR = 3500; 

let activeDonors = [];
let browserInstance = null;
let isShuttingDown = false;

/**
 * Функція для максимально швидкого та чистого завершення.
 */
async function gracefulShutdown() {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logLine("🛑", "Завершення... Очищуємо бази даних...");

  // Відключаємо слухачі сигналів, щоб Windows не "спамила" помилками
  process.removeAllListeners("SIGINT");
  process.removeAllListeners("SIGTERM");

  // 1. Спочатку закриваємо БАЗИ (це пріоритет, щоб зникли -wal файли)
  for (const donor of activeDonors) {
    try {
      if (donor.db) {
        await donor.db.close();
      }
    } catch (e) {}
  }

  // 2. Потім пробуємо закрити браузер
  if (browserInstance) {
    try {
      // Для Windows: просто вбиваємо процес браузера, не чекаючи від нього відповіді
      const proc = browserInstance.process();
      if (proc) proc.kill('SIGKILL'); 
      // Даємо Puppeteer знати, що ми закінчили
      await browserInstance.disconnect();
    } catch (e) {}
  }

  logLine("🏁", "Всі ресурси звільнено. Тимчасові файли БД мають зникнути.");
  
  // Виходимо миттєво
  process.exit(0);
}

// Реєструємо обробники
process.on("SIGINT", gracefulShutdown);
process.on("SIGTERM", gracefulShutdown);

/**
 * Виводить зведену чергу по всіх активних донорах
 */
async function printQueueSummary() {
  const stats = [];
  for (const donor of activeDonors) {
    try {
      const countRow = await donor.db.db.get(`SELECT COUNT(*) as c FROM Urls WHERE UrlType IS NULL`);
      const count = countRow ? countRow.c : 0;
      if (count > 0) {
        stats.push(`  ${donor.config.id} (Залишилось: ${count})`);
      }
    } catch (e) {}
  }
  
  if (stats.length > 0) {
    logLine("📊", "ЗАГАЛЬНА ЧЕРГА:\n" + stats.join("\n"));
  }
}

async function main() {
  logLine("🚀", "Ініціалізація Глобального Чекера...");

  const pkgPath = path.join(ROOT_DIR, "package.json");
  if (!fs.existsSync(pkgPath)) {
    logLine("❌", "Не знайдено package.json!");
    return;
  }
  const pkgInfo = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));

  for (const [scriptName, scriptCmd] of Object.entries(pkgInfo.scripts || {})) {
    if (scriptName.startsWith("check:") && scriptName !== "check:global") {
      const match = scriptCmd.match(/-w\s+([\w\-\/]+)/);
      if (match) {
        const workspacePath = match[1];
        const checkerFilePath = path.join(ROOT_DIR, workspacePath, "checker.js");

        if (fs.existsSync(checkerFilePath)) {
          try {
            const moduleUrl = pathToFileURL(checkerFilePath).href;
            const checkerModule = await import(moduleUrl);

            if (checkerModule.CONFIG && checkerModule.singleChecker) {
              const dbPath = path.join(DATA_DIR, checkerModule.CONFIG.dbName);
              if (fs.existsSync(dbPath)) {
                 const db = new Database(checkerModule.CONFIG.dbName);
                 await db.connect();
                 activeDonors.push({
                   config: checkerModule.CONFIG,
                   singleChecker: checkerModule.singleChecker,
                   db: db,
                   lastRequestTime: 0
                 });
                 logLine("🔌", `Підключено: ${checkerModule.CONFIG.id}`);
              }
            }
          } catch (e) {
            logLine("⚠️", `Не вдалося підключити ${workspacePath}: ${e.message}`);
          }
        }
      }
    }
  }

  if (activeDonors.length === 0) {
    logLine("❌", "Не знайдено активних донорів.");
    return;
  }

  // Виводимо початкову статистику перед стартом
  await printQueueSummary();

  const isHeadless = process.env.HEADLESS !== "0"; 
  const { browser, createPage } = await launchPuppeteer(isHeadless, true);
  browserInstance = browser;
  const page = await createPage();

  let running = true;
  let totalChecked = 0;
  let cycleCount = 0; // Лічильник циклів "каруселі"

  while (running && !isShuttingDown) {
     let processedInCycle = 0;

     for (const donor of activeDonors) {
       if (isShuttingDown) break;

       const row = await donor.db.db.get(`SELECT Url FROM Urls WHERE UrlType IS NULL LIMIT 1`);
       if (!row) continue;

       processedInCycle++;
       const url = row.Url;

       const now = Date.now();
       const elapsed = now - donor.lastRequestTime;
       if (elapsed < MIN_DELAY_PER_DONOR) {
         await sleep(MIN_DELAY_PER_DONOR - elapsed);
       }
       
       if (isShuttingDown) break;
       logLine("⏳", `[${donor.config.id}] ${url}`);
       
       try {
         donor.lastRequestTime = Date.now();
         await donor.singleChecker(url, page, donor.db);
         totalChecked++;
       } catch (err) {
         logLine("❌", `[${donor.config.id}] Помилка: ${err.message}`);
       }
     }

     if (processedInCycle === 0) {
       running = false;
       logLine("🟢", "Всі посилання оброблені.");
     } else {
       // Рахуємо пройдений цикл
       cycleCount++;
       // Кожні 10 циклів виводимо статистику
       if (cycleCount % 10 === 0 && !isShuttingDown) {
         await printQueueSummary();
       }
     }
  }

  if (!isShuttingDown) {
    await gracefulShutdown();
  }
}

main().catch(err => {
  logLine("❌", `Критична помилка: ${err.message}`);
  gracefulShutdown();
});