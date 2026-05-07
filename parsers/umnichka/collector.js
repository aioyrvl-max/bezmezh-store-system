// parsers/umnichka/collector.js (ESM)
// Завантажує sitemap Umnichka, витягує sitemap_products-*.xml 
// і бере з них ТІЛЬКИ українські посилання (https://umnichka.com/ua/*.html)

import axios from "axios";
import * as cheerio from "cheerio";
import { Database } from "@book-eco/shared/db.js";
import { logLine, sleep } from "@book-eco/shared/utils.js";

const DB_NAME = "umnichka.sqlite";
const SITEMAP_INDEX_URL = "https://umnichka.com/sitemap.xml";

// Функція для безпечного завантаження XML
async function fetchXml(url) {
  try {
    const { data } = await axios.get(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
      },
      timeout: 30000
    });
    return data;
  } catch (err) {
    logLine("❌", `Помилка завантаження ${url}: ${err.message}`);
    return null;
  }
}

async function main() {
  logLine("🚀", `Запуск збору посилань: Umnichka`);
  const db = new Database(DB_NAME);
  await db.connect();
  
  // Створюємо стандартні таблиці для бази Umnichka
  await db.ensureStandardTables("umnichkaBooks");

  logLine("📥", `Завантаження індексу мапи сайту: ${SITEMAP_INDEX_URL}`);
  const indexXml = await fetchXml(SITEMAP_INDEX_URL);

  if (!indexXml) {
    logLine("❌", "Не вдалося завантажити головну мапу сайту. Завершення.");
    await db.close();
    return;
  }

  const $ = cheerio.load(indexXml, { xmlMode: true });
  const subSitemaps = [];

  // Шукаємо всі посилання в головній мапі
  $("loc").each((_, el) => {
    const loc = $(el).text().trim();
    // ФІЛЬТР МАРШРУТІВ: беремо ТІЛЬКИ sitemap_products-
    if (loc && loc.includes("sitemap_products-") && loc.endsWith(".xml")) {
      subSitemaps.push(loc);
    }
  });

  if (subSitemaps.length === 0) {
    logLine("⚠️", "Не знайдено підкарт із товарами (sitemap_products-).");
    await db.close();
    return;
  }

  logLine("📂", `Знайдено ${subSitemaps.length} вкладених Sitemap із товарами. Обробляємо...`);

  let allLinks = new Set();

  for (let i = 0; i < subSitemaps.length; i++) {
    const smUrl = subSitemaps[i];
    logLine("⏳", `[${i + 1}/${subSitemaps.length}] Читання: ${smUrl}`);

    const smXml = await fetchXml(smUrl);
    if (smXml) {
      const $sm = cheerio.load(smXml, { xmlMode: true });
      let count = 0;
      
      $sm("loc").each((_, el) => {
        const loc = $(el).text().trim();
        // СУВОРИЙ ФІЛЬТР ТОВАРІВ: тільки українські посилання /ua/ і тільки сторінки товарів .html
        if (loc && loc.startsWith("https://umnichka.com/ua/") && loc.endsWith(".html")) {
          allLinks.add(loc);
          count++;
        }
      });
      logLine("🔎", `Знайдено українських товарів у цій карті: ${count}`);
    }

    await sleep(1000); // Пауза, щоб не покласти сервер донора
  }

  const urlsArray = Array.from(allLinks);
  if (urlsArray.length > 0) {
    logLine("📊", `Загалом знайдено товарних посилань: ${urlsArray.length}`);
    const inserted = await db.insertNewUrls(urlsArray);
    logLine("✅", `Нових посилань додано в базу: ${inserted}`);
  } else {
    logLine("⚠️", "Не знайдено жодного товарного посилання.");
  }

  await db.close();
  logLine("🏁", "Збір завершено!");
}

main();