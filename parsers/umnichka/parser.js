// parsers/umnichka/parser.js (ESM)
// Повний парсер Umnichka (Prom.ua). 
// Виправлено: Ціна та Наявність беруться з JSON-LD.
// Виправлено: Хлібні крихти фільтруються незалежно від регістру, а остання категорія не видаляється випадково.

import { Database } from "../../shared/db.js";
import { logLine, normSpace, digitsOnly, normalizeIsbn13 } from "../../shared/utils.js";
import * as cheerio from "cheerio";

export const CONFIG = { 
  id: "umnichka", 
  dbName: "umnichka.sqlite", 
  tableName: "umnichkaBooks" 
};

// Допоміжна функція для уникнення дублікатів
function addUnique(item, arr) {
  const clean = String(item || '').trim();
  if (clean && !arr.includes(clean)) {
    arr.push(clean);
  }
}

export async function parseData(url, isbn, page) {
  // 1. Отримуємо сторінку та перевіряємо статус-код (HTTP 404)
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const status = response ? response.status() : 0;

  // Очікуємо завантаження H1 або ціни
  await page.waitForSelector('h1, .product_price', { timeout: 15000 }).catch(() => {});

  const domHtml = await page.content();
  const $ = cheerio.load(domHtml);

  // ==========================================
  // 2. ПЕРЕВІРКА НА 404 АБО ПОМИЛКУ
  // ==========================================
  const pageTitle = $('title').text().toLowerCase();
  const isError = status >= 400 || pageTitle.includes('404') || pageTitle.includes('не знайдено');

  if (isError) {
    logLine("⚠️", `[umnichka] Сторінка недоступна (HTTP ${status} / 404). Затираємо ціни та статус... -> ${url}`);
    
    const db = new Database(CONFIG.dbName);
    await db.connect();
    await db.db.run(
      `UPDATE ${CONFIG.tableName} SET Price = '', OldPrice = '', Status = 'Немає в наявності', ParsingDate = ? WHERE Url = ?`,
      [new Date().toISOString(), url]
    );
    await db.close();
    
    return null; 
  }

  const h1Text = normSpace($('h1 > .product_name').first().text()) || normSpace($('h1').first().text());

  // ==========================================
  // 3. ЗБІР ДАНИХ З JSON-LD (Schema.org)
  // ==========================================
  let schemaPrice = "";
  let schemaStatus = "";
  let breadcrumbs = [];
  let rawIsbn = isbn || "";

  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const json = JSON.parse($(el).html());

      // Функція обробки товару (Ціна, Статус, ISBN)
      const extractProduct = (prod) => {
        if (prod.sku && !rawIsbn) rawIsbn = String(prod.sku);
        if (prod.offers) {
          const offer = Array.isArray(prod.offers) ? prod.offers[0] : prod.offers;
          if (offer.price) schemaPrice = String(offer.price);
          if (offer.availability) {
            schemaStatus = offer.availability.includes('InStock') ? "В наявності" : "Немає в наявності";
          }
        }
      };

      // Функція обробки хлібних крихт
      const extractBreadcrumbs = (bread) => {
        if (bread && bread.itemListElement) {
           breadcrumbs = bread.itemListElement.map(item => normSpace(item.name || item.item?.name)).filter(Boolean);
        }
      };

      if (json['@type'] === 'Product') {
        extractProduct(json);
      } else if (json['@type'] === 'BreadcrumbList' || json['@type'] === 'http://schema.org/BreadcrumbList') {
        extractBreadcrumbs(json);
      } else if (Array.isArray(json)) {
        const prod = json.find(j => j['@type'] === 'Product');
        if (prod) extractProduct(prod);
        const bread = json.find(j => j['@type'] === 'BreadcrumbList' || j['@type'] === 'http://schema.org/BreadcrumbList');
        if (bread) extractBreadcrumbs(bread);
      } else if (json['@graph']) {
        const prod = json['@graph'].find(j => j['@type'] === 'Product');
        if (prod) extractProduct(prod);
        const bread = json['@graph'].find(j => j['@type'] === 'BreadcrumbList' || j['@type'] === 'http://schema.org/BreadcrumbList');
        if (bread) extractBreadcrumbs(bread);
      }
    } catch (e) { }
  });

  // ==========================================
  // 4. ЦІНИ ТА СТАТУС
  // ==========================================
  // Пріоритет: JSON-LD розмітка, фолбек: DOM
  const priceText = schemaPrice || $('.product_price').first().text();
  const finalPrice = digitsOnly(priceText);
  const finalOldPrice = ""; 

  let statusText = schemaStatus;
  if (!statusText) {
    const availableNode = $('.b-product-data__item.b-product-data__item_type_available[data-qaid="presence_data"]');
    statusText = availableNode.length > 0 ? (normSpace(availableNode.text()) || "В наявності") : "Немає в наявності";
  }

  if (!finalPrice) {
    statusText = "Немає в наявності";
  }

  // ==========================================
  // 5. ОЧИЩЕННЯ ХЛІБНИХ КРИХТ
  // ==========================================
  // Робимо фільтр нечутливим до регістру (щоб зловити як "Інтернет-магазин...", так і "інтернет-магазин...")
  const excludedCrumbsLower = [
     "інтернет-магазин умнічка - книги, іграшки, набори для творчості",
     "товари та послуги"
  ];
  
  breadcrumbs = breadcrumbs.filter(crumb => !excludedCrumbsLower.includes(crumb.toLowerCase()));
  
  // Видаляємо останній елемент, ТІЛЬКИ якщо він збігається з назвою книги (H1).
  // Prom.ua зазвичай не додає книгу в крошки, тому "наосліп" видаляти останній пункт не можна.
  if (breadcrumbs.length > 0 && breadcrumbs[breadcrumbs.length - 1].toLowerCase() === h1Text.toLowerCase()) {
    breadcrumbs.pop();
  }

  // ==========================================
  // 6. ЗОБРАЖЕННЯ
  // ==========================================
  const images = [];
  $('.b-product-view img').each((_, el) => {
    let src = $(el).attr('src');
    if (src) {
      // Замінюємо розмірні суфікси (напр. _w640_h640_) на звичайне нижнє підкреслення
      src = src.replace(/_w\d+_h\d+_/i, '_');
      addUnique(src, images);
    }
  });

  // ==========================================
  // 7. ХАРАКТЕРИСТИКИ
  // ==========================================
  const chars = [];
  $('.b-product-info > tbody > tr[data-qaid="attribute_item"]').each((_, el) => {
    const label = normSpace($(el).find('td.b-product-info__cell[data-qaid="attribute_name"]').text().replace(/:$/, ''));
    const value = normSpace($(el).find('td.b-product-info__cell[data-qaid="attribute_value"]').text());
    
    if (label && value) chars.push({ label, value });
  });

  const charMap = new Map();
  chars.forEach(it => charMap.set(`${it.label}::${it.value}`, it));

  // ==========================================
  // 8. ДОДАТКОВИЙ ПОШУК ISBN (якщо не знайдено в JSON-LD)
  // ==========================================
  if (!rawIsbn || !normalizeIsbn13(rawIsbn)) {
    const codeSpan = $('span[data-qaid="product_code"]');
    if (codeSpan.length > 0) {
      rawIsbn = codeSpan.text().trim() || codeSpan.attr('title') || "";
    }
  }

  if (!rawIsbn || !normalizeIsbn13(rawIsbn)) {
    const charIsbn = Array.from(charMap.values()).find(c => c.label.toUpperCase().includes('ISBN'));
    if (charIsbn) rawIsbn = charIsbn.value;
  }

  const parsedIsbn = normalizeIsbn13(rawIsbn);

  // ==========================================
  // 9. ОПИС ТА ФОРМУВАННЯ ОБ'ЄКТА
  // ==========================================
  const description = normSpace($('.b-user-content').text());

  const bookData = {
    Url: url,
    H1: h1Text,
    SeoTitle: normSpace($('title').text()),
    SeoDescription: normSpace($('meta[name="description"]').attr('content')),
    ISBN: parsedIsbn,
    Price: finalPrice,
    OldPrice: finalOldPrice,
    Status: statusText,
    Description: description,
    Images: JSON.stringify(images),
    Preview: JSON.stringify([]), 
    Characteristics: JSON.stringify(Array.from(charMap.values())),
    Categories: JSON.stringify([]), // Категорії зберігаються у хлібних крихтах
    Breadcrumbs: JSON.stringify(breadcrumbs),
    ParsingDate: new Date().toISOString()
  };

  return bookData;
}