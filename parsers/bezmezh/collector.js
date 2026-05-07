// parsers/bezmezh/collector.js (ESM)
// Збирає посилання з мапи сайту bezmezh.store

import { Database } from "@book-eco/shared/db.js";
import { parseSitemap, logLine } from "@book-eco/shared/utils.js";

const DB_NAME = "bezmezh.sqlite";
const SITEMAP_URL = "https://bezmezh.store/index.php?route=record/google_sitemap_blog";

async function main() {
  logLine("🚀", `Запуск збору посилань: Bezmezh Store`);
  const db = new Database(DB_NAME);
  await db.connect();
  
  // Створюємо стандартні таблиці
  await db.ensureStandardTables("bezmezhBooks");

  logLine("📥", `Завантаження мапи сайту: ${SITEMAP_URL}`);
  
  // Збираємо всі посилання, що знаходяться в тегах <loc>
  const urls = await parseSitemap(SITEMAP_URL, (url) => {
    return url.startsWith("https://bezmezh.store/") && !url.endsWith(".xml");
  });
  
  if (urls.length > 0) {
    logLine("📊", `Загалом знайдено посилань: ${urls.length}`);
    const inserted = await db.insertNewUrls(urls);
    logLine("✅", `Нових посилань додано в базу: ${inserted}`);
  } else {
    logLine("⚠️", "Не знайдено жодного посилання. Перевірте структуру XML.");
  }

  await db.close();
  logLine("🏁", "Збір завершено!");
}

main();