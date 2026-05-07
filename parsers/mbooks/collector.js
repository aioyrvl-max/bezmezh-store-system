// parsers/mbooks/collector.js (ESM)

import { Database } from "@book-eco/shared/db.js";
import { parseSitemap, logLine } from "@book-eco/shared/utils.js";

const DB_NAME = "mbooks.sqlite";
const SITEMAP_URL = "https://mbooks.com.ua/sitemap-books.xml";

async function main() {
  logLine("🚀", `Запуск збору посилань: Mbooks`);
  const db = new Database(DB_NAME);
  await db.connect();
  await db.ensureStandardTables("mbooksBooks");

  logLine("📥", `Завантаження мапи сайту: ${SITEMAP_URL}`);
  
  // Фільтр: беремо тільки посилання, що містять /book/
  const urls = await parseSitemap(SITEMAP_URL, (url) => url.includes("/book/"));
  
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