// scripts/migrate.js (ESM)
// Скрипт для міграції даних зі старих баз у нову структуру

import sqlite3 from "sqlite3";
import { open } from "sqlite";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "url";
import { Database } from "../shared/db.js";
import { logLine } from "../shared/utils.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, "../data");

// Конфігурація: звідки куди качаємо
const MIGRATIONS = [
  {
    oldDb: "BookYe_DB.sqlite",
    newDb: "book-ye.sqlite",
    newTable: "bookYeBooks",
    query: "SELECT u.Url, b.yeISBN, b.seoTitle, b.h1, b.seoDescription, b.breadcrumbs, b.characteristics, b.categories, b.description, b.price, b.oldPrice, b.status, b.images, b.preview, b.parsingDate FROM yeBooks b JOIN Urls u ON b.UrlId = u.UrlId"
  },
  {
    oldDb: "Yakaboo_DB2.sqlite",
    newDb: "yakaboo.sqlite",
    newTable: "yakabooBooks",
    query: "SELECT u.Url, b.ykbISBN, b.seoTitle, b.h1, b.seoDescription, b.breadcrumbs, b.characteristics, b.categories, b.description, b.price, b.oldPrice, b.status, b.images, b.preview, b.parsingDate FROM ykbBooks b JOIN Urls u ON b.UrlId = u.UrlId"
  },
  {
    oldDb: "mbooksComUa_DB.sqlite",
    newDb: "mbooks.sqlite",
    newTable: "mbooksBooks",
    query: "SELECT Url, Images as images, ISBN as isbn, SeoTitle as seoTitle, SeoDescription as seoDescription, H1 as h1, Breadcrumbs as breadcrumbs, Description as description, Price as price, OldPrice as oldPrice, Status as status, ParsingDate as parsingDate FROM mBook"
  },
  {
    oldDb: "sensInUa_BD.sqlite",
    newDb: "sens.sqlite",
    newTable: "sensBooks",
    query: "SELECT Url, Images as images, ISBN as isbn, SeoTitle as seoTitle, SeoDescription as seoDescription, H1 as h1, Breadcrumbs as breadcrumbs, Description as description, Price as price, OldPrice as oldPrice, Status as status, ParsingDate as parsingDate FROM sensBook"
  }
];

async function main() {
  logLine("🚀", "Запуск масштабної міграції баз даних...");

  for (const m of MIGRATIONS) {
    const oldDbPath = path.join(DATA_DIR, m.oldDb);
    
    if (!fs.existsSync(oldDbPath)) {
      logLine("⚠️", `Стару базу ${m.oldDb} не знайдено в папці data/. Пропускаємо.`);
      continue;
    }

    logLine("⏳", `Підключення до старої бази: ${m.oldDb}`);
    const oldDb = await open({ filename: oldDbPath, driver: sqlite3.Database });
    
    logLine("⏳", `Створення/Відкриття нової бази: ${m.newDb}`);
    const newDb = new Database(m.newDb);
    await newDb.connect();
    await newDb.ensureStandardTables(m.newTable); // Створює нові поля, якщо треба

    try {
      const rows = await oldDb.all(m.query);
      logLine("📊", `Прочитано ${rows.length} записів зі старої бази. Переносимо...`);

      if (rows.length === 0) {
        await oldDb.close();
        await newDb.close();
        continue;
      }

      await newDb.db.exec("BEGIN TRANSACTION");
      
      const stmtUrls = await newDb.db.prepare("INSERT OR IGNORE INTO Urls (Url, UrlType, UrlAddDate) VALUES (?, 'book', ?)");
      const stmtBooks = await newDb.db.prepare(`
        INSERT OR REPLACE INTO ${m.newTable} (
          Url, Images, ISBN, SeoTitle, SeoDescription, H1, Breadcrumbs, 
          Description, Price, OldPrice, Status, ParsingDate, Characteristics, Categories, Preview
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      let count = 0;
      for (const row of rows) {
        if (!row.Url) continue;

        // Нормалізуємо дані незалежно від того, з якої бази вони прийшли
        const isbn = row.isbn ?? row.yeISBN ?? row.ykbISBN ?? '';
        const pDate = row.parsingDate ?? new Date().toISOString();

        // 1. Додаємо в Urls
        await stmtUrls.run(row.Url, pDate);

        // 2. Додаємо в таблицю книг
        await stmtBooks.run(
          row.Url,
          row.images ?? '',
          isbn,
          row.seoTitle ?? '',
          row.seoDescription ?? '',
          row.h1 ?? '',
          row.breadcrumbs ?? '',
          row.description ?? '',
          row.price ?? '',
          row.oldPrice ?? '',
          row.status ?? '',
          pDate,
          row.characteristics ?? '',
          row.categories ?? '',
          row.preview ?? ''
        );
        count++;
      }

      await stmtUrls.finalize();
      await stmtBooks.finalize();
      await newDb.db.exec("COMMIT");

      logLine("✅", `Міграція ${m.oldDb} -> ${m.newDb} успішна! Перенесено: ${count}`);
    } catch (err) {
      await newDb.db.exec("ROLLBACK").catch(() => {});
      logLine("❌", `Помилка міграції ${m.oldDb}: ${err.message}`);
    }

    await oldDb.close();
    await newDb.close();
  }

  logLine("🏁", "Всі міграції завершено! Нові БД готові до роботи.");
}

main();