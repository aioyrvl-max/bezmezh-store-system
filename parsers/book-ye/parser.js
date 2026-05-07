// parsers/book-ye/parser.js (ESM)
// Повний парсер Book-ye з витягуванням зображень із Magento JSON 
// та правильним об'єднанням описів. Додано обробку 404 та очікування DOM для крихт.

import { logLine, normSpace, digitsOnly } from "../../shared/utils.js";
import { Database } from "../../shared/db.js";
import * as cheerio from "cheerio";

export const CONFIG = { 
  id: "book-ye", 
  dbName: "book-ye.sqlite", 
  tableName: "bookYeBooks" 
};

// Допоміжна функція для уникнення дублікатів зображень
function addUniqueImage(src, arr) {
  const clean = String(src || '').trim();
  if (clean && !arr.includes(clean)) {
    arr.push(clean);
  }
}

export async function parseData(url, isbn, page) {
  // Отримуємо response для витягування сирого HTML (для скриптів Magento) та перевірки статус-коду
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const status = response ? response.status() : 0;
  
  let rawHtml = "";
  try {
    rawHtml = await response.text();
  } catch (e) {}

  // Очікуємо DOM-елементи. Час збільшено до 25000мс для гарантованого завантаження хлібних крихт
  await page.waitForSelector('.breadcrumbs .items .item:not(.home)', { timeout: 25000 }).catch(() => {});
  
  const domHtml = await page.content();
  const $ = cheerio.load(domHtml);
  const $raw = cheerio.load(rawHtml);

  // ==========================================
  // 0. ПЕРЕВІРКА НА 404 АБО ПОМИЛКУ
  // ==========================================
  const pageTitle = $('title').text().toLowerCase();
  const isError = status >= 400 || pageTitle.includes('404') || pageTitle.includes('не знайдено');

  if (isError) {
    logLine("⚠️", `[book-ye] Сторінка недоступна (HTTP ${status} / 404). Затираємо ціни та статус... -> ${url}`);
    
    // Відкриваємо точкове з'єднання для безпечного оновлення тільки потрібних полів
    const db = new Database(CONFIG.dbName);
    await db.connect();
    await db.db.run(
      `UPDATE ${CONFIG.tableName} SET Price = '', OldPrice = '', Status = 'Немає в наявності', ParsingDate = ? WHERE Url = ?`,
      [new Date().toISOString(), url]
    );
    await db.close();
    
    // Повертаємо null, щоб глобальний парсер не перезаписав інші збережені дані (опис, фото тощо)
    return null; 
  }

  // ==========================================
  // 1. ЦІНИ
  // ==========================================
  const newPriceText = $('[id^="product-price-"] .price').first().text();
  const oldPriceText = $('[id^="old-price-"] .price').first().text();

  const finalPrice = digitsOnly(newPriceText) || digitsOnly(oldPriceText);
  const finalOldPrice = (digitsOnly(newPriceText) && digitsOnly(oldPriceText)) ? digitsOnly(oldPriceText) : "";

  // ==========================================
  // 2. ХАРАКТЕРИСТИКИ
  // ==========================================
  const characteristics = [];
  $('table.additional-attributes tr').each((i, el) => {
    const label = normSpace($(el).find('th').text());
    const value = normSpace($(el).find('td').text());
    if (label && value) characteristics.push({ label, value });
  });

  // ==========================================
  // 3. ХЛІБНІ КРИХТИ
  // ==========================================
  const breadcrumbs = [];
  // Використовуємо :not(.home), щоб відсіяти найперший елемент "Книгарня Є"
  $('.breadcrumbs .items .item:not(.home)').each((_, el) => {
    const text = normSpace($(el).text());
    if (text && !breadcrumbs.includes(text)) breadcrumbs.push(text);
  });

  // ==========================================
  // 4. ЗОБРАЖЕННЯ ТА ПРЕВ'Ю (З Magento Init)
  // ==========================================
  const images = [];
  
  $raw('script[type="text/x-magento-init"]').each((_, el) => {
    try {
      const jsonStr = $raw(el).html();
      // Шукаємо конфігурацію галереї
      if (jsonStr.includes('[data-gallery-role=gallery-placeholder]')) {
        const parsed = JSON.parse(jsonStr);
        const galleryData = parsed['[data-gallery-role=gallery-placeholder]']?.['mage/gallery/gallery']?.data;
        
        if (Array.isArray(galleryData)) {
          galleryData.forEach(item => {
            if (item.full) {
              addUniqueImage(item.full, images);
            }
          });
        }
      }
    } catch (e) {}
  });

  const preview = [];
  $('iframe[data-src*="pdf.html"]').each((_, el) => {
    const src = $(el).attr('data-src');
    if (src && !preview.includes(src)) preview.push(src);
  });

  // ==========================================
  // 5. ОПИС ТА H1
  // ==========================================
  const h1Text = normSpace($('h1.page-title').text());

  // Об'єднання опису з 4-х різних блоків з переносом рядків
  const descParts = [];
  const addDesc = (selector) => {
    $(selector).each((_, el) => {
      const txt = normSpace($(el).text());
      // Запобігаємо дублюванню однакових абзаців
      if (txt && !descParts.includes(txt)) {
        descParts.push(txt);
      }
    });
  };

  addDesc('.prod_attributes > p');
  addDesc('.prod_shortdesc');
  addDesc('#tab-label-description');
  addDesc('#description');

  const finalDescription = descParts.join('\n');

  // ==========================================
  // 6. ФОРМУВАННЯ ОБ'ЄКТА
  // ==========================================
  const bookData = {
    Url: url,
    ISBN: isbn || characteristics.find(c => c.label.toUpperCase().includes('ISBN'))?.value || "",
    H1: h1Text,
    SeoTitle: normSpace($('title').text()),
    SeoDescription: normSpace($('meta[name="description"]').attr('content')),
    Price: finalPrice,
    OldPrice: finalOldPrice,
    Status: finalPrice ? (normSpace($('.availability').first().text()) || "В наявності") : "Немає в наявності",
    Description: finalDescription,
    Images: JSON.stringify(images),
    Preview: JSON.stringify(preview),
    Characteristics: JSON.stringify(characteristics),
    Breadcrumbs: JSON.stringify(breadcrumbs),
    ParsingDate: new Date().toISOString()
  };

  return bookData;
}