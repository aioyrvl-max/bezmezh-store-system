// scripts/cleanup_isbns.js (ESM)
// Скрипт очищення невалідних ISBN з баз даних

import { Database } from "../shared/db.js";
import { logLine, normalizeIsbn13 } from "../shared/utils.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, "../data");

// Список баз та їхніх основних таблиць
const DATABASES = [
  { file: "yakaboo.sqlite", table: "yakabooBooks" },
  { file: "book-ye.sqlite", table: "bookYeBooks" },
  { file: "sens.sqlite", table: "sensBooks" },
  { file: "mbooks.sqlite", table: "mbooksBooks" }
];

async function main() {
  logLine("🚀", "Початок глобального очищення баз даних від невалідних ISBN...");

  for (const target of DATABASES) {
    const dbPath = path.join(DATA_DIR, target.file);
    
    if (!fs.existsSync(dbPath)) {
      logLine("⚠️", `Базу ${target.file} не знайдено в папці data/. Пропуск.`);
      continue;
    }

    logLine("⏳", `Відкриття бази: ${target.file} (таблиця ${target.table})`);
    const db = new Database(target.file);
    await db.connect();

    try {
      // Витягуємо всі Url та ISBN для перевірки
      const books = await db.db.all(`SELECT Url, ISBN FROM ${target.table}`);
      logLine("📊", `Всього записів у таблиці ${target.table}: ${books.length}`);

      const invalidUrls = [];
      const validUrls = [];
      
      for (const book of books) {
        // Використовуємо нашу сувору перевірку (978... або 979...)
        const validIsbn = normalizeIsbn13(book.ISBN);
        if (!validIsbn) {
          invalidUrls.push(book.Url);
        } else {
          validUrls.push(book.Url);
        }
      }

      if (invalidUrls.length > 0 || validUrls.length > 0) {
        await db.db.exec("BEGIN TRANSACTION");
        
        // 1. ОБРОБКА НЕВАЛІДНИХ ТОВАРІВ
        if (invalidUrls.length > 0) {
          logLine("🧹", `Знайдено "сміттєвих" товарів (без валідного ISBN): ${invalidUrls.length}. Очищуємо...`);
          
          const deleteStmt = await db.db.prepare(`DELETE FROM ${target.table} WHERE Url = ?`);
          const updateInvalidStmt = await db.db.prepare(`UPDATE Urls SET UrlType = 'not_book' WHERE Url = ?`);

          for (const url of invalidUrls) {
            await deleteStmt.run(url);
            await updateInvalidStmt.run(url);
          }

          await deleteStmt.finalize();
          await updateInvalidStmt.finalize();
        }

        // 2. ОБРОБКА ВАЛІДНИХ ТОВАРІВ (КНИГ)
        if (validUrls.length > 0) {
          logLine("📖", `Знайдено валідних книг: ${validUrls.length}. Позначаємо як 'book' у Urls...`);
          
          const updateValidStmt = await db.db.prepare(`UPDATE Urls SET UrlType = 'book' WHERE Url = ?`);
          
          for (const url of validUrls) {
            await updateValidStmt.run(url);
          }
          
          await updateValidStmt.finalize();
        }
        
        await db.db.exec("COMMIT");
        logLine("✅", `Успішно оновлено базу ${target.file}.`);
      } else {
        logLine("🟢", `У базі ${target.file} немає даних для оновлення.`);
      }

    } catch (e) {
      logLine("❌", `Помилка під час обробки ${target.file}: ${e.message}`);
      await db.db.exec("ROLLBACK").catch(() => {});
    } finally {
      await db.close();
    }
  }

  logLine("🏁", "Всі бази успішно проскановано та очищено!");
}

main();