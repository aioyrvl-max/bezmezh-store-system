// scripts/global_collector.js (ESM)
// Оркестратор для автоматичного збору посилань з усіх доступних донорів.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { logLine } from "../shared/utils.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "../");
const PARSERS_DIR = path.resolve(ROOT_DIR, "parsers");

async function main() {
  logLine("🚀", "Запуск Глобального ЛінкКоллектора...");

  // 1. Отримуємо список усіх папок у parsers/
  const donors = fs.readdirSync(PARSERS_DIR).filter(folder => {
    const fullPath = path.join(PARSERS_DIR, folder);
    return fs.lstatSync(fullPath).isDirectory() && fs.existsSync(path.join(fullPath, "collector.js"));
  });

  if (donors.length === 0) {
    logLine("❌", "Не знайдено жодного донора з файлом collector.js");
    return;
  }

  logLine("📊", `Знайдено донорів для збору: ${donors.length} (${donors.join(", ")})`);

  let successCount = 0;
  let failCount = 0;

  // 2. Послідовно запускаємо кожен колектор
  for (const donor of donors) {
    logLine("⏳", `Початок збору для: ${donor.toUpperCase()}`);
    
    const collectorPath = path.join(PARSERS_DIR, donor, "collector.js");

    try {
      // Використовуємо spawnSync для виведення логів у реальному часі в консоль
      const result = spawnSync("node", [collectorPath], {
        cwd: path.join(PARSERS_DIR, donor),
        stdio: "inherit", // Це дозволяє бачити емодзі та логи самого колектора
        shell: true
      });

      if (result.status === 0) {
        logLine("✅", `Донор ${donor} успішно оброблений.`);
        successCount++;
      } else {
        logLine("⚠️", `Донор ${donor} завершився з кодом помилки: ${result.status}`);
        failCount++;
      }
    } catch (err) {
      logLine("❌", `Критична помилка при запуску ${donor}: ${err.message}`);
      failCount++;
    }

    console.log("--------------------------------------------------");
  }

  logLine("🏁", "Глобальний збір завершено!");
  logLine("📈", `Успішно: ${successCount}, Помилок: ${failCount}`);
}

main().catch(err => {
  logLine("❌", `Помилка оркестратора: ${err.message}`);
});