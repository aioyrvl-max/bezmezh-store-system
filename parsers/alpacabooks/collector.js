// parsers/alpacabooks/collector.js (ESM)
// Завантажує sitemap Alpacabooks та зберігає посилання в базу

import { Database } from "@book-eco/shared/db.js";
import { parseSitemap, logLine } from "@book-eco/shared/utils.js";

const DB_NAME = "alpacabooks.sqlite";
const SITEMAP_URL = "https://alpacabooks.com.ua/sitemap_index.xml";

async function main() {
  logLine("🚀", `Запуск збору посилань: Alpacabooks`);
  const db = new Database(DB_NAME);
  await db.connect();
  
  // Створюємо стандартні таблиці для нового донора
  await db.ensureStandardTables("alpacabooksBooks");

  logLine("📥", `Завантаження мапи сайту: ${SITEMAP_URL}`);
  
  // sitemap_index.xml містить посилання на product-sitemap.xml тощо.
  // Фільтруємо тільки ті посилання, що ведуть на сторінку товару (містять /product/)
  const urls = await parseSitemap(SITEMAP_URL, (url) => {
    return url.includes("/product/");
  });
  
  if (urls.length > 0) {
    logLine("📊", `Загалом знайдено товарних посилань: ${urls.length}`);
    const inserted = await db.insertNewUrls(urls);
    logLine("✅", `Нових посилань додано в базу: ${inserted}`);
  } else {
    logLine("⚠️", "Не знайдено жодного посилання. Перевірте доступність Sitemap.");
  }

  await db.close();
  logLine("🏁", "Збір завершено!");
}

main();