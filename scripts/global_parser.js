// scripts/global_parser.js (ESM)
// Оркестратор для послідовного запуску всіх скриптів parser.js

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { logLine } from "../shared/utils.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "../");
const PARSERS_DIR = path.resolve(ROOT_DIR, "parsers");

// Асинхронний запуск, що не блокує систему та передає ліміт пам'яті
function runParserAsync(donor, parserPath) {
  return new Promise((resolve) => {
    const proc = spawn("node", [parserPath], {
      cwd: path.join(PARSERS_DIR, donor),
      stdio: "inherit",
      shell: true,
      env: {
        ...process.env,
        // Передаємо 4ГБ ліміту пам'яті прямо в дочірній парсер
        NODE_OPTIONS: "--max-old-space-size=4096"
      }
    });

    proc.on("close", (code) => resolve(code));
    proc.on("error", (err) => {
      logLine("❌", `Помилка процесу ${donor}: ${err.message}`);
      resolve(1);
    });
  });
}

async function main() {
  logLine("🚀", "Запуск Глобального Парсера (Stage 4)...");

  const donors = fs.readdirSync(PARSERS_DIR).filter(folder => {
    const fullPath = path.join(PARSERS_DIR, folder);
    return fs.lstatSync(fullPath).isDirectory() && fs.existsSync(path.join(fullPath, "parser.js"));
  });

  if (donors.length === 0) {
    logLine("❌", "Не знайдено жодного донора з файлом parser.js");
    return;
  }

  logLine("📊", `Донорів у черзі на парсинг: ${donors.length}`);

  for (const donor of donors) {
    logLine("⏳", `Парсинг: ${donor.toUpperCase()}`);
    const parserPath = path.join(PARSERS_DIR, donor, "parser.js");

    try {
      const code = await runParserAsync(donor, parserPath);

      if (code !== 0) {
        logLine("⚠️", `Донор ${donor} завершився з кодом ${code} (можливий збій).`);
      } else {
        logLine("✅", `Донор ${donor} успішно завершено.`);
      }
    } catch (err) {
      logLine("❌", `Збій запуску ${donor}: ${err.message}`);
    }
    console.log("--------------------------------------------------");
  }

  logLine("🏁", "Глобальний парсинг завершено!");
}

main().catch(err => logLine("❌", `Помилка: ${err.message}`));