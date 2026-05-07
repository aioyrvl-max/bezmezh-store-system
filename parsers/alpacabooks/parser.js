// parsers/alpacabooks/parser.js (ESM)
// Повний парсер Alpacabooks (на базі WooCommerce). 
// Виправлено: Ціна береться гарантовано з JSON-LD (Schema.org), а якщо ціна "0" — вона перетворюється на пустоту.

import { Database } from "../../shared/db.js";
import { logLine, normSpace, digitsOnly, normalizeIsbn13 } from "../../shared/utils.js";
import * as cheerio from "cheerio";

export const CONFIG = { 
  id: "alpacabooks", 
  dbName: "alpacabooks.sqlite", 
  tableName: "alpacabooksBooks" 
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

  // Очікуємо завантаження H1
  await page.waitForSelector('h1.product_title', { timeout: 15000 }).catch(() => {});

  const domHtml = await page.content();
  const $ = cheerio.load(domHtml);

  // ==========================================
  // 2. ПЕРЕВІРКА НА 404 АБО ПОМИЛКУ
  // ==========================================
  const pageTitle = $('title').text().toLowerCase();
  const isError = status >= 400 || pageTitle.includes('404') || pageTitle.includes('не знайдено') || pageTitle.includes('not found');

  if (isError) {
    logLine("⚠️", `[alpacabooks] Сторінка недоступна (HTTP ${status} / 404). Затираємо ціни та статус... -> ${url}`);
    
    const db = new Database(CONFIG.dbName);
    await db.connect();
    await db.db.run(
      `UPDATE ${CONFIG.tableName} SET Price = '', OldPrice = '', Status = 'Немає в наявності', ParsingDate = ? WHERE Url = ?`,
      [new Date().toISOString(), url]
    );
    await db.close();
    
    return null; 
  }

  // ==========================================
  // 3. ЦІНИ (JSON-LD ПРІОРИТЕТ)
  // ==========================================
  let newPriceText = "";
  let oldPriceText = "";

  // 3.1 Шукаємо ціну в мікророзмітці Schema.org (найнадійніший спосіб)
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const jsonStr = $(el).html();
      const json = JSON.parse(jsonStr);
      
      // Рекурсивна функція пошуку Offer
      const findOfferPrice = (obj) => {
        if (!obj) return null;
        if (Array.isArray(obj)) {
          for (const item of obj) {
            const p = findOfferPrice(item);
            if (p !== null && p !== undefined) return p;
          }
        } else if (typeof obj === 'object') {
          if ((obj['@type'] === 'Offer' || obj['@type'] === 'http://schema.org/Offer') && obj.price !== undefined) {
            return obj.price;
          }
          for (const key in obj) {
            const p = findOfferPrice(obj[key]);
            if (p !== null && p !== undefined) return p;
          }
        }
        return null;
      };

      const priceFound = findOfferPrice(json);
      if (priceFound !== null && priceFound !== undefined) {
        newPriceText = String(priceFound);
      }
    } catch (e) { /* ігноруємо помилки парсингу окремих блоків */ }
  });

  // 3.2 Резервний пошук в HTML (якщо мікророзмітка відсутня або пошкоджена)
  if (!newPriceText) {
    newPriceText = $('.price ins .woocommerce-Price-amount bdi').first().text() ||
                   $('.price ins .amount').first().text() ||
                   $('ins .woocommerce-Price-amount').first().text() ||
                   $('.entry-summary .price bdi').first().text() ||
                   $('.entry-summary .price .amount').first().text() ||
                   $('.price bdi').first().text() ||
                   $('.price .amount').first().text() ||
                   $('p.price').first().text();
  }

  // 3.3 Стара ціна (беремо з HTML)
  oldPriceText = $('.price del .woocommerce-Price-amount bdi').first().text() ||
                 $('.price del .amount').first().text() ||
                 $('del .woocommerce-Price-amount').first().text();

  // Конвертуємо копійки: "250,00" -> "250.00"
  if (newPriceText) newPriceText = newPriceText.replace(',', '.');
  if (oldPriceText) oldPriceText = oldPriceText.replace(',', '.');

  let finalPrice = digitsOnly(newPriceText);
  let finalOldPrice = digitsOnly(oldPriceText);

  // ЖОРСТКА ПЕРЕВІРКА: Якщо ціна витягнулась як "0", робимо її пустотою
  if (finalPrice === "0") {
    finalPrice = "";
  }
  if (finalOldPrice === "0") {
    finalOldPrice = "";
  }

  // ==========================================
  // 4. СТАТУС НАЯВНОСТІ
  // ==========================================
  const statusBlock = $('.entry-summary > .entry-summary-top > .inventory_status').clone();
  statusBlock.find('.stock-title').remove();
  
  let statusText = normSpace(statusBlock.text()) || normSpace($('p.stock').text()) || "В наявності";
  
  // Якщо ціни немає (або вона була "0" і стала ""), ставимо Немає в наявності
  if (!finalPrice) {
    statusText = "Немає в наявності";
  }

  // ==========================================
  // 5. ЗОБРАЖЕННЯ
  // ==========================================
  const images = [];
  $('.woocommerce-product-gallery__wrapper > .woocommerce-product-gallery__image > a').each((_, el) => {
    const href = $(el).attr('href');
    if (href) addUnique(href, images);
  });

  // ==========================================
  // 6. ХЛІБНІ КРИХТИ
  // ==========================================
  const breadcrumbs = [];
  const excludedCrumbs = ['Головна', 'Книги'];
  
  $('.woocommerce-breadcrumb a').each((_, el) => {
    const text = normSpace($(el).text());
    if (text && !excludedCrumbs.includes(text)) {
      addUnique(text, breadcrumbs);
    }
  });

  // ==========================================
  // 7. ХАРАКТЕРИСТИКИ
  // ==========================================
  const chars = [];
  $('.woocommerce-product-attributes tr.woocommerce-product-attributes-item').each((_, el) => {
    const label = normSpace($(el).find('th.woocommerce-product-attributes-item__label').text().replace(/:$/, ''));
    const value = normSpace($(el).find('td.woocommerce-product-attributes-item__value').text());
    
    if (label && value) chars.push({ label, value });
  });

  const charMap = new Map();
  chars.forEach(it => charMap.set(`${it.label}::${it.value}`, it));

  // ==========================================
  // 8. ISBN
  // ==========================================
  let rawIsbn = isbn || "";

  // 1. Пошук ISBN прямо в URL (як у чекері)
  if (!rawIsbn) {
    const urlMatch = url.match(/-(\d{13})-\d+\/?$/);
    if (urlMatch) rawIsbn = urlMatch[1];
  }

  // 2. Пошук у таблиці характеристик
  if (!rawIsbn) {
    const charIsbn = Array.from(charMap.values()).find(c => c.label.toUpperCase().includes('ISBN'));
    if (charIsbn) rawIsbn = charIsbn.value;
  }

  const parsedIsbn = normalizeIsbn13(rawIsbn);

  // ==========================================
  // 9. ОПИС ТА БАЗОВІ ДАНІ
  // ==========================================
  const description = normSpace($('.woocommerce-Tabs-panel--description').text());

  // ==========================================
  // 10. ФОРМУВАННЯ ОБ'ЄКТА
  // ==========================================
  const bookData = {
    Url: url,
    H1: normSpace($('.entry-summary > h1.product_title').first().text()) || normSpace($('h1').first().text()),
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
    Categories: JSON.stringify([]), 
    Breadcrumbs: JSON.stringify(breadcrumbs),
    ParsingDate: new Date().toISOString()
  };

  return bookData;
}