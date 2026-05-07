// parsers/bezmezh/parser.js (ESM)
// Парсер для Bezmezh (Основний магазин).
// Реалізовано: чистка картинок (cache + суфікси), точні селектори, 
// дедуплікація характеристик та обробка 404 помилок.

import { Database } from "../../shared/db.js";
import { logLine, normSpace, digitsOnly, normalizeIsbn13 } from "../../shared/utils.js";
import * as cheerio from "cheerio";

export const CONFIG = { 
  id: "bezmezh", 
  dbName: "bezmezh.sqlite", 
  tableName: "bezmezhBooks" 
};

// Допоміжна функція для уникнення дублікатів зображень та крихт
function addUnique(item, arr) {
  const clean = String(item || '').trim();
  if (clean && !arr.includes(clean)) {
    arr.push(clean);
  }
}

// Функція чистки URL зображень згідно з вашим правилом
const cleanImageHref = (href) => {
  if (!href) return '';
  try {
    let cleaned = href;
    // Тільки якщо це кешоване зображення, прибираємо cache та вирізаємо суфікс розміру
    if (cleaned.includes('/cache/')) {
      cleaned = cleaned.replace('/cache/', '/');
      const lastDash = cleaned.lastIndexOf('-');
      const lastDot = cleaned.lastIndexOf('.');
      
      // Переконуємось, що дефіс дійсно стоїть перед розширенням
      if (lastDash !== -1 && lastDot !== -1 && lastDash < lastDot) {
        cleaned = cleaned.substring(0, lastDash) + cleaned.substring(lastDot);
      }
    }
    return cleaned.split('?')[0]; // Прибираємо можливі query-параметри
  } catch {
    return href;
  }
};

export async function parseData(url, isbn, page) {
  // 1. Отримуємо response для перевірки статус-коду (HTTP 404)
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const status = response ? response.status() : 0;

  // 2. Очікуємо ключові елементи сторінки
  await page.waitForSelector('h1.catalogue__product-name, h1, .catalogue__price', { timeout: 15000 }).catch(() => {});

  const domHtml = await page.content();
  const $ = cheerio.load(domHtml);

  // ==========================================
  // 3. ПЕРЕВІРКА НА 404 АБО ПОМИЛКУ
  // ==========================================
  const pageTitle = $('title').text().toLowerCase();
  const isError = status >= 400 || pageTitle.includes('404') || pageTitle.includes('не знайдено');

  if (isError) {
    logLine("⚠️", `[bezmezh] Сторінка недоступна (HTTP ${status} / 404). Затираємо ціни та статус... -> ${url}`);
    
    // Відкриваємо точкове з'єднання для безпечного оновлення статусу
    const db = new Database(CONFIG.dbName);
    await db.connect();
    await db.db.run(
      `UPDATE ${CONFIG.tableName} SET Price = '', OldPrice = '', Status = 'Немає в наявності', ParsingDate = ? WHERE Url = ?`,
      [new Date().toISOString(), url]
    );
    await db.close();
    
    return null; // Зупиняємо парсинг, щоб зберегти старі описи/фото в базі
  }

  // ==========================================
  // 4. ЦІНИ
  // ==========================================
  const newPriceText = $('.products-full-list__price > .catalogue__price').first().text() || $('.catalogue__price').first().text();
  const oldPriceText = $('.products-full-list__price > .catalogue__price-old').first().text() || $('.catalogue__price-old').first().text();

  const finalPrice = digitsOnly(newPriceText);
  const finalOldPrice = digitsOnly(oldPriceText);

  // ==========================================
  // 5. СТАТУС НАЯВНОСТІ
  // ==========================================
  let statusText = normSpace($('.product-info__availability').text()) || "В наявності";
  // Якщо ціни немає - товару точно немає в наявності
  if (!finalPrice) {
    statusText = "Немає в наявності";
  }

  // ==========================================
  // 6. ХАРАКТЕРИСТИКИ
  // ==========================================
  const pairs = [];
  
  // ВАРІАНТ 1: .product-info__table (.product-info__list-term / .product-info__list-desc)
  try {
    const labels = $('.product-info__table .product-info__list-term')
      .map((_, el) => normSpace($(el).text()))
      .get();
    const values = $('.product-info__table .product-info__list-desc')
      .map((_, el) => normSpace($(el).text()))
      .get();
    
    const len = Math.min(labels.length, values.length);
    for (let i = 0; i < len; i++) {
      if (labels[i] && values[i]) pairs.push({ label: labels[i], value: values[i] });
    }
  } catch {}

  // ВАРІАНТ 2: .product-info__table-v2 tr > td:first, td:nth-child(2)
  try {
    $('.product-info__table-v2 tr').each((_, tr) => {
      const tds = $(tr).find('td');
      if (tds.length >= 2) {
        const label = normSpace($(tds[0]).text());
        const value = normSpace($(tds[1]).text());
        if (label && value) pairs.push({ label, value });
      }
    });
  } catch {}

  // Дедуплікація характеристик за парою label+value
  const charMap = new Map();
  if (pairs.length) {
    pairs.forEach((p) => charMap.set(`${p.label}::${p.value}`, p));
  }
  const characteristics = Array.from(charMap.values());

  // Витягуємо та нормалізуємо чистий ISBN
  let rawIsbn = isbn;
  if (!rawIsbn) {
    const isbnObj = characteristics.find(c => c.label.toUpperCase().includes('ISBN'));
    if (isbnObj) rawIsbn = isbnObj.value;
  }
  const parsedIsbn = normalizeIsbn13(rawIsbn);

  // ==========================================
  // 7. ЗОБРАЖЕННЯ
  // ==========================================
  const images = [];
  $('a.js-fancy-img').each((_, el) => {
    let href = $(el).attr('href');
    if (href) addUnique(cleanImageHref(href), images);
  });

  // Резервний варіант, якщо сторінка не відрендерила js-fancy-img
  if (images.length === 0) {
    $('.product-info__image img').each((_, el) => {
      let src = $(el).attr('src');
      if (src) addUnique(cleanImageHref(src), images);
    });
  }

  // ==========================================
  // 8. ХЛІБНІ КРИХТИ
  // ==========================================
  let breadcrumbs = [];
  try {
    const allCrumbs = $('.breadcrumb__list-item')
      .map((_, li) => normSpace($(li).find('a').text() || $(li).text()))
      .get()
      .filter(Boolean);

    // Відкидаємо перший елемент ("Головна") та останній (назва самої книги)
    if (allCrumbs.length > 2) {
      breadcrumbs = allCrumbs.slice(1, -1); 
    }
  } catch {}

  // ==========================================
  // 9. ОПИС ТА БАЗОВІ ДАНІ
  // ==========================================
  const description = normSpace($('.tab-content-description > .tabs-content__inner').text());

  const bookData = {
    Url: url,
    H1: normSpace($('h1.catalogue__product-name').first().text()) || normSpace($('h1').first().text()),
    SeoTitle: normSpace($('title').text()),
    SeoDescription: normSpace($('meta[name="description"]').attr('content')),
    ISBN: parsedIsbn,
    Price: finalPrice,
    OldPrice: finalOldPrice,
    Status: statusText,
    Description: description,
    Images: JSON.stringify(images),
    Preview: JSON.stringify([]),
    Characteristics: JSON.stringify(characteristics),
    Breadcrumbs: JSON.stringify(breadcrumbs),
    ParsingDate: new Date().toISOString()
  };

  return bookData;
}