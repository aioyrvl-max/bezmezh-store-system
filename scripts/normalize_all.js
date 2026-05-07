// scripts/normalize_all.js (ESM)
// Скрипт, який обходить усі наявні бази та запускає "прикольчики" нормалізації.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Database } from "../shared/db.js";
import { logLine } from "../shared/utils.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, "../data");

// Карта відповідності файлів до назв таблиць (якщо вони відрізняються від стандарту)
const CUSTOM_TABLES = {
  "BookYe_DB.sqlite": "yeBooks",
  "Yakaboo_DB2.sqlite": "ykbBooks",
  "mbooksComUa_DB.sqlite": "mBook",
  "sensInUa_BD.sqlite": "sensBook"
};

async function main() {
  logLine("🧹", "Запуск Глобальної Нормалізації та Очищення баз даних...");

  if (!fs.existsSync(DATA_DIR)) {
    logLine("❌", "Папку data/ не знайдено.");
    return;
  }

  const files = fs.readdirSync(DATA_DIR).filter(f => f.endsWith(".sqlite"));

  if (files.length === 0) {
    logLine("⚠️", "У папці data/ не знайдено жодної бази .sqlite.");
    return;
  }

  logLine("📊", `Знайдено баз для обробки: ${files.length}`);

  for (const file of files) {
    logLine("⏳", `Обробка файлу: ${file}`);
    
    // Визначаємо назву таблиці: або з карти, або за стандартом (назва_файлуBooks)
    let tableName = CUSTOM_TABLES[file];
    if (!tableName) {
      const baseName = file.replace(".sqlite", "");
      // mbooks.sqlite -> mbooksBooks, sens.sqlite -> sensBooks
      tableName = baseName.includes("-") 
        ? baseName.replace(/-([a-z])/g, (g) => g[1].toUpperCase()) + "Books"
        : baseName + "Books";
      
      // Спеціальні випадки для наших донорів
      if (baseName === 'book-ye') tableName = 'bookYeBooks';
      if (baseName === 'book-ua') tableName = 'bookUaBooks';
    }

    const db = new Database(file);
    try {
      await db.connect();
      
      // Перевіряємо чи існує таблиця в цій базі перед нормалізацією
      const tableExists = await db.db.get(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`, [tableName]);
      
      if (tableExists) {
        await db.normalizeDatabase(tableName);
      } else {
        logLine("⚠️", `В базі ${file} не знайдено таблицю ${tableName}. Пропускаємо.`);
      }

    } catch (e) {
      logLine("❌", `Помилка при обробці ${file}: ${e.message}`);
    } finally {
      await db.close();
    }
  }

  logLine("🏁", "Глобальна нормалізація завершена. Всі бази чисті!");
}

main().catch(err => logLine("❌", `Критична помилка: ${err.message}`));