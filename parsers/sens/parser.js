// parsers/sens/parser.js (ESM)
// Оновлений парсер Sens: h1.product-title, 404-обробка, дедуплікація та всі загальні покращення.

import { logLine, normSpace, digitsOnly } from "../../shared/utils.js";
import { Database } from "../../shared/db.js";
import * as cheerio from "cheerio";

export const CONFIG = { 
  id: "sens", 
  dbName: "sens.sqlite", 
  tableName: "sensBooks" 
};

// Допоміжна функція для уникнення дублікатів
function addUnique(item, arr) {
  const clean = String(item || '').trim();
  if (clean && !arr.includes(clean)) {
    arr.push(clean);
  }
}

export async function parseData(url, isbn, page) {
  // 1. Отримуємо response для перевірки статус-коду (HTTP 404 / 500)
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const status = response ? response.status() : 0;

  // 2. Очікуємо ключові елементи сторінки
  await page.waitForSelector('h1.product-title, .product-price__item', { timeout: 15000 }).catch(() => {});

  const domHtml = await page.content();
  const $ = cheerio.load(domHtml);

  // ==========================================
  // 3. ПЕРЕВІРКА НА 404 АБО ПОМИЛКУ
  // ==========================================
  const pageTitle = $('title').text().toLowerCase();
  const isError = status >= 400 || pageTitle.includes('404') || pageTitle.includes('не знайдено');

  if (isError) {
    logLine("⚠️", `[sens] Сторінка недоступна (HTTP ${status} / 404). Затираємо ціни та статус... -> ${url}`);
    
    // Відкриваємо точкове з'єднання для безпечного оновлення тільки потрібних полів
    const db = new Database(CONFIG.dbName);
    await db.connect();
    await db.db.run(
      `UPDATE ${CONFIG.tableName} SET Price = '', OldPrice = '', Status = 'Немає в наявності', ParsingDate = ? WHERE Url = ?`,
      [new Date().toISOString(), url]
    );
    await db.close();
    
    return null; // Зупиняємо парсинг, щоб не перезаписати існуючі дані порожніми
  }

  // ==========================================
  // 4. ЦІНИ
  // ==========================================
  const newPriceText = $('.product-price__item').first().text();
  const oldPriceText = $('.product-price__old-price').first().text();

  const finalPrice = digitsOnly(newPriceText);
  const finalOldPrice = digitsOnly(oldPriceText);

  // ==========================================
  // 5. ХАРАКТЕРИСТИКИ
  // ==========================================
  const characteristics = [];
  $('.product-features__row').each((i, el) => {
    const label = normSpace($(el).find('th.product-features__cell--h').text().replace(/:$/, ''));
    const value = normSpace($(el).find('td.product-features__cell').text());
    if (label && value) characteristics.push({ label, value });
  });

  // Дедуплікація характеристик
  const charMap = new Map();
  characteristics.forEach(it => charMap.set(`${it.label}::${it.value}`, it));

  // ==========================================
  // 6. ЗОБРАЖЕННЯ
  // ==========================================
  const images = [];
  $('.gallery__link').each((i, el) => {
    let href = $(el).attr('data-href')?.trim();
    if (href) {
      if (href.startsWith('/')) href = 'https://sens.in.ua' + href;
      addUnique(href, images);
    }
  });

  // ==========================================
  // 7. ОПИС ТА ХЛІБНІ КРИХТИ
  // ==========================================
  const breadcrumbs = [];
  $('.breadcrumbs a, .breadcrumb a').each((_, el) => {
    const text = normSpace($(el).text());
    const lowerText = text.toLowerCase();
    // Відсіюємо як "Головну", так і "Інтернет-магазин книг"
    if (text && lowerText !== 'головна' && lowerText !== 'інтернет-магазин книг') {
      addUnique(text, breadcrumbs);
    }
  });

  const description = normSpace($('.product-description, #description, .description').text()) || "";

  // ==========================================
  // 8. СТАТУС НАЯВНОСТІ
  // ==========================================
  let statusText = normSpace($('.product-header__availability').text()) || "В наявності";
  if (!finalPrice) {
    statusText = "Немає в наявності";
  }

  // ==========================================
  // 9. ФОРМУВАННЯ ОБ'ЄКТА
  // ==========================================
  const bookData = {
    Url: url,
    H1: normSpace($('h1.product-title').first().text()) || normSpace($('h1').first().text()),
    SeoTitle: normSpace($('title').text()),
    SeoDescription: normSpace($('meta[name="description"]').attr('content')),
    ISBN: isbn || Array.from(charMap.values()).find(c => c.label.toUpperCase().includes('ISBN'))?.value || "",
    Price: finalPrice,
    OldPrice: finalOldPrice,
    Status: statusText,
    Description: description,
    Images: JSON.stringify(images),
    Preview: JSON.stringify([]), // Sens зазвичай не має прев'ю
    Characteristics: JSON.stringify(Array.from(charMap.values())),
    Breadcrumbs: JSON.stringify(breadcrumbs),
    ParsingDate: new Date().toISOString()
  };

  return bookData;
}