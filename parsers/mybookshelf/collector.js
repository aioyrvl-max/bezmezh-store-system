// parsers/mybookshelf/collector.js (ESM)
// Завантажує sitemap MyBookshelf та зберігає посилання в базу.
// Оскільки структура URL плоска, беремо всі сторінки (відсіємо категорії на Етапі 3).

import { Database } from "@book-eco/shared/db.js";
import { parseSitemap, logLine } from "@book-eco/shared/utils.js";

const DB_NAME = "mybookshelf.sqlite";
const SITEMAP_URL = "https://mybookshelf.com.ua/sitemap.xml";

async function main() {
  logLine("🚀", `Запуск збору посилань: MyBookshelf`);
  const db = new Database(DB_NAME);
  await db.connect();
  
  // Створюємо стандартні таблиці для бази MyBookshelf
  await db.ensureStandardTables("mybookshelfBooks");

  logLine("📥", `Завантаження мапи сайту: ${SITEMAP_URL}`);
  
  // Беремо всі посилання, що належать домену (окрім технічних XML)
  const urls = await parseSitemap(SITEMAP_URL, (url) => {
    return url.startsWith("https://mybookshelf.com.ua/") && !url.endsWith(".xml");
  });
  
  if (urls.length > 0) {
    logLine("📊", `Загалом знайдено посилань (включно з категоріями): ${urls.length}`);
    const inserted = await db.insertNewUrls(urls);
    logLine("✅", `Нових посилань додано в базу: ${inserted}`);
  } else {
    logLine("⚠️", "Не знайдено жодного посилання. Перевірте доступність Sitemap.");
  }

  await db.close();
  logLine("🏁", "Збір завершено!");
}

main();