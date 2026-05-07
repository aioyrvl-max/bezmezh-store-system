// parsers/book-ua/collector.js (ESM)
// Завантажує sitemap Book.ua та зберігає посилання в базу

import { Database } from "@book-eco/shared/db.js";
import { parseSitemap, logLine } from "@book-eco/shared/utils.js";

const DB_NAME = "book-ua.sqlite";
const SITEMAP_URL = "https://book.ua/media/sitemap.xml";

async function main() {
  logLine("🚀", `Запуск збору посилань: Book.ua`);
  const db = new Database(DB_NAME);
  await db.connect();
  
  // Створюємо стандартні таблиці для нового донора
  await db.ensureStandardTables("bookUaBooks");

  logLine("📥", `Завантаження мапи сайту: ${SITEMAP_URL}`);
  
  // У sitemap-1-1.xml є і категорії, і товари.
  // Забираємо всі посилання сайту, окрім технічних XML-файлів.
  // Не-книжкові сторінки (категорії, контакти) ми відсіємо на Етапі 3 (UrlTypeCheck).
  const urls = await parseSitemap(SITEMAP_URL, (url) => {
    return url.startsWith("https://book.ua/") && !url.endsWith(".xml");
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