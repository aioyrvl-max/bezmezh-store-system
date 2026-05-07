// parsers/knigoland/parser.js (ESM)
// Повний парсер Knigoland. Витягує більшість даних із Schema.org (JSON-LD),
// а ціни та характеристики — з DOM-елементів. 
// Включає всі глобальні покращення (обробка 404, нормалізація ISBN, суворий статус).

import { logLine, normSpace, digitsOnly, normalizeIsbn13 } from "../../shared/utils.js";
import { Database } from "../../shared/db.js";
import * as cheerio from "cheerio";

export const CONFIG = { 
  id: "knigoland", 
  dbName: "knigoland.sqlite", 
  tableName: "knigolandBooks" 
};

// Універсальний екстрактор для Schema.org
function extractSchema($, type) {
  let result = null;
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const json = JSON.parse($(el).html());
      if (json['@type'] === type) {
        result = json;
      } else if (Array.isArray(json)) {
        const found = json.find(i => i['@type'] === type);
        if (found) result = found;
      } else if (json['@graph']) {
        const found = json['@graph'].find(i => i['@type'] === type);
        if (found) result = found;
      }
    } catch (e) { /* ігноруємо помилки парсингу окремих блоків */ }
  });
  return result;
}

// Допоміжна функція для уникнення дублікатів
function addUnique(item, arr) {
  const clean = String(item || '').trim();
  if (clean && !arr.includes(clean)) {
    arr.push(clean);
  }
}

export async function parseData(url, isbn, page) {
  // 1. Отримуємо сторінку та код відповіді (для 404)
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const status = response ? response.status() : 0;

  // Очікуємо базові елементи (h1 або ціну)
  await page.waitForSelector('h1, .prices .price', { timeout: 15000 }).catch(() => {});
  
  // Даємо час скриптам гідратації Next.js
  await new Promise(r => setTimeout(r, 1500));

  const domHtml = await page.content();
  const $ = cheerio.load(domHtml);

  // ==========================================
  // 2. ПЕРЕВІРКА НА 404 АБО ПОМИЛКУ
  // ==========================================
  const pageTitle = $('title').text().toLowerCase();
  const isError = status >= 400 || pageTitle.includes('404') || pageTitle.includes('не знайдено');

  if (isError) {
    logLine("⚠️", `[knigoland] Сторінка недоступна (HTTP ${status} / 404). Затираємо ціни та статус... -> ${url}`);
    
    const db = new Database(CONFIG.dbName);
    await db.connect();
    await db.db.run(
      `UPDATE ${CONFIG.tableName} SET Price = '', OldPrice = '', Status = 'Немає в наявності', ParsingDate = ? WHERE Url = ?`,
      [new Date().toISOString(), url]
    );
    await db.close();
    
    return null; // Зупиняємо парсинг, щоб не стерти описи чи фотографії
  }

  // ==========================================
  // 3. ВИТЯГУВАННЯ SCHEMA.ORG
  // ==========================================
  const productSchema = extractSchema($, "Product") || {};
  const bookSchema = extractSchema($, "Book") || {};
  const breadcrumbSchema = extractSchema($, "BreadcrumbList") || {};

  // ==========================================
  // 4. БАЗОВІ ДАНІ ТА SEO
  // ==========================================
  const h1Text = normSpace($('h1').first().text());
  const seoTitle = normSpace($('title').text());
  const seoDesc = normSpace($('meta[name="description"]').attr('content'));
  
  // Description з Product Schema
  const description = normSpace(productSchema.description || '');

  // ==========================================
  // 5. ЦІНИ ТА СТАТУС
  // ==========================================
  const priceText = $('.prices .price').first().text();
  const oldPriceText = $('.prices .old-price').first().text();

  const finalPrice = digitsOnly(priceText);
  const finalOldPrice = digitsOnly(oldPriceText);

  // Статус з Product Schema
  let statusText = "Немає в наявності";
  const offers = Array.isArray(productSchema.offers) ? productSchema.offers[0] : (productSchema.offers || {});
  const availabilityUrl = offers.availability || productSchema.availability || "";
  
  if (availabilityUrl.includes('InStock')) {
    statusText = "В наявності";
  }

  // Глобальне правило: якщо немає ціни - товару немає
  if (!finalPrice) {
    statusText = "Немає в наявності";
  }

  // ==========================================
  // 6. ЗОБРАЖЕННЯ
  // ==========================================
  const images = [];
  if (Array.isArray(productSchema.image)) {
    productSchema.image.forEach(img => addUnique(img, images));
  } else if (typeof productSchema.image === 'string') {
    addUnique(productSchema.image, images);
  }

  // ==========================================
  // 7. ХЛІБНІ КРИХТИ (Без першого і останнього)
  // ==========================================
  let breadcrumbs = [];
  if (breadcrumbSchema.itemListElement && Array.isArray(breadcrumbSchema.itemListElement)) {
    breadcrumbs = breadcrumbSchema.itemListElement
      .map(item => normSpace(item.name || item.item?.name))
      .filter(Boolean);
  }
  
  // Пропускаємо перший (зазвичай "Головна") та останній (назва товару)
  if (breadcrumbs.length > 2) {
    breadcrumbs = breadcrumbs.slice(1, -1);
  } else {
    breadcrumbs = [];
  }

  // ==========================================
  // 8. ХАРАКТЕРИСТИКИ
  // ==========================================
  const characteristics = [];
  
  // Знаходимо span зі словом "Характеристики", піднімаємось до батьківського блоку
  // і шукаємо всі сусідні/вкладені div.flex.items-start
  $('span').filter((_, el) => normSpace($(el).text()) === 'Характеристики')
    .parent()
    .find('div.flex.items-start')
    .each((_, el) => {
      // Назви характеристик у .whitespace-nowrap
      const label = normSpace($(el).find('.whitespace-nowrap').text().replace(/:$/, ''));
      // Значення у .whitespace-wrap (всередині може бути span або a)
      const value = normSpace($(el).find('.whitespace-wrap').text());
      
      if (label && value) characteristics.push({ label, value });
    });

  // Дедуплікація характеристик
  const charMap = new Map();
  characteristics.forEach(it => charMap.set(`${it.label}::${it.value}`, it));

  // ==========================================
  // 9. ISBN
  // ==========================================
  let rawIsbn = isbn || bookSchema.isbn || "";
  
  if (!rawIsbn) {
    const charIsbn = characteristics.find(c => c.label.toUpperCase().includes('ISBN'));
    if (charIsbn) rawIsbn = charIsbn.value;
  }
  
  const parsedIsbn = normalizeIsbn13(rawIsbn);

  // ==========================================
  // 10. ФОРМУВАННЯ ОБ'ЄКТА
  // ==========================================
  return {
    Url: url,
    H1: h1Text,
    SeoTitle: seoTitle,
    SeoDescription: seoDesc,
    ISBN: parsedIsbn,
    Price: finalPrice,
    OldPrice: finalOldPrice,
    Status: statusText,
    Description: description,
    Images: JSON.stringify(images),
    Preview: JSON.stringify([]), // У Knigoland зазвичай немає фрагментів у такому вигляді
    Characteristics: JSON.stringify(Array.from(charMap.values())),
    Breadcrumbs: JSON.stringify(breadcrumbs),
    ParsingDate: new Date().toISOString()
  };
}