// parsers/book-ye/collector.js (ESM)

import { Database } from "@book-eco/shared/db.js";
import { launchPuppeteer } from "@book-eco/shared/browser.js";
import { logLine, sleep } from "@book-eco/shared/utils.js";

const DB_NAME = "book-ye.sqlite";
const SITEMAP_URL = "https://book-ye.com.ua/media/sitemap/sitemap_index.xml";

function extractLocs(xml) {
  const result = [];
  const re = /<loc>\s*(.*?)\s*<\/loc>/gi;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const u = (m[1] || "").trim();
    if (u) result.push(u);
  }
  return result;
}

async function fetchXmlViaPuppeteer(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
  
  let content = await page.content();
  
  // Якщо Cloudflare видав "Just a moment", чекаємо і перезавантажуємо
  if (content.toLowerCase().includes("just a moment") || content.toLowerCase().includes("cf-challenge")) {
    logLine("🛡️", `Cloudflare виявлено на ${url}. Чекаємо 10 секунд...`);
    await sleep(10000);
    content = await page.content();
  }
  
  return content;
}

async function main() {
  logLine("🚀", `Запуск збору посилань: Book-ye (через браузер)`);
  const db = new Database(DB_NAME);
  await db.connect();
  await db.ensureStandardTables("bookYeBooks");

  const { browser, createPage } = await launchPuppeteer(true, true);
  const page = await createPage();

  logLine("📥", `Завантаження індексу мапи сайту: ${SITEMAP_URL}`);
  
  try {
    const indexXml = await fetchXmlViaPuppeteer(page, SITEMAP_URL);
    const subSitemaps = extractLocs(indexXml);
    
    logLine("📂", `Знайдено ${subSitemaps.length} вкладених Sitemap. Обробляємо...`);
    
    let allLinks = new Set();
    
    for (let i = 0; i < subSitemaps.length; i++) {
      const smUrl = subSitemaps[i];
      logLine("⏳", `[${i + 1}/${subSitemaps.length}] Читання: ${smUrl}`);
      
      const smXml = await fetchXmlViaPuppeteer(page, smUrl);
      
      // Підкарти (sitemap_1, sitemap_2...) містять тільки товари з категоріями.
      // Беремо всі посилання, окрім тих, що ведуть на інші .xml файли.
      const links = extractLocs(smXml).filter(u => u.startsWith("https://book-ye.com.ua/") && !u.endsWith(".xml"));
      
      links.forEach(l => allLinks.add(l));
      await sleep(1000); // Пауза для безпеки
    }

    const urlsArray = Array.from(allLinks);
    if (urlsArray.length > 0) {
      logLine("📊", `Загалом знайдено товарних посилань: ${urlsArray.length}`);
      const inserted = await db.insertNewUrls(urlsArray);
      logLine("✅", `Нових посилань додано в базу: ${inserted}`);
    } else {
      logLine("⚠️", "Не знайдено жодного посилання.");
    }
  } catch (err) {
    logLine("❌", `Критична помилка: ${err.message}`);
  } finally {
    await page.close();
    await browser.close();
    await db.close();
    logLine("🏁", "Збір завершено!");
  }
}

main();