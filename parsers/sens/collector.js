// parsers/sens/collector.js (ESM)
// Завантажує sitemap Sens та зберігає посилання в базу

import { Database } from "@book-eco/shared/db.js";
import { parseSitemap, logLine } from "@book-eco/shared/utils.js";

const DB_NAME = "sens.sqlite";
const SITEMAP_URL = "https://sens.in.ua/content/export/sens.in.ua/catalog-sitemap.xml";

async function main() {
  logLine("🚀", `Запуск збору посилань: Sens`);
  const db = new Database(DB_NAME);
  await db.connect();
  await db.ensureStandardTables("sensBooks");

  logLine("📥", `Завантаження мапи сайту: ${SITEMAP_URL}`);
  
  // catalog-sitemap.xml містить ТІЛЬКИ товари, без спільних префіксів типу /catalog/
  // Тому ми просто беремо всі валідні посилання з цього файлу.
  const urls = await parseSitemap(SITEMAP_URL, (url) => url.startsWith("https://sens.in.ua/"));
  
  if (urls.length > 0) {
    logLine("📊", `Знайдено товарних посилань: ${urls.length}`);
    const inserted = await db.insertNewUrls(urls);
    logLine("✅", `Нових посилань додано в базу: ${inserted}`);
  } else {
    logLine("⚠️", "Не знайдено жодного посилання.");
  }

  await db.close();
  logLine("🏁", "Збір завершено!");
}

main();