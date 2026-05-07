// parsers/book-ua/parser.js (ESM)
// Повний парсер Book.ua. Витягує зображення та прев'ю з Nuxt Payload (devalue).
// Виправлено: злипання характеристик, автоматичне розставлення ком, ігнорування кнопок типу "Всі автори".

import { Database } from "../../shared/db.js";
import { logLine, normSpace, digitsOnly, normalizeIsbn13 } from "../../shared/utils.js";
import * as cheerio from "cheerio";

export const CONFIG = { 
  id: "book-ua", 
  dbName: "book-ua.sqlite", 
  tableName: "bookUaBooks" 
};

// Допоміжна функція для уникнення дублікатів
function addUnique(item, arr) {
  const clean = String(item || '').trim();
  if (clean && !arr.includes(clean)) {
    arr.push(clean);
  }
}

export async function parseData(url, isbn, page) {
  // 1. Отримуємо response для перевірки статус-коду (HTTP 404)
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const status = response ? response.status() : 0;

  // 2. Очікуємо ключові елементи сторінки
  await page.waitForSelector('h1.product__title, .product-trade__info', { timeout: 15000 }).catch(() => {});
  
  // Даємо час на гідратацію Vue/Nuxt
  await new Promise(r => setTimeout(r, 2000));

  const domHtml = await page.content();
  const $ = cheerio.load(domHtml);

  // ==========================================
  // 3. ПЕРЕВІРКА НА 404 АБО ПОМИЛКУ
  // ==========================================
  const pageTitle = $('title').text().toLowerCase();
  const isError = status >= 400 || pageTitle.includes('404') || pageTitle.includes('не знайдено');

  if (isError) {
    logLine("⚠️", `[book-ua] Сторінка недоступна (HTTP ${status} / 404). Затираємо ціни та статус... -> ${url}`);
    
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
  // 4. ЦІНИ ТА СТАТУС
  // ==========================================
  const newPriceText = $('.product-trade__info .price .price__current .price__current-value').first().text();
  const oldPriceText = $('.product-trade__info .price .price__old .price__old-value').first().text();

  const finalPrice = digitsOnly(newPriceText);
  const finalOldPrice = digitsOnly(oldPriceText);

  let statusText = normSpace($('.product-trade__info .product-stock .product-stock__value').text()) || "В наявності";
  if (!finalPrice) {
    statusText = "Немає в наявності";
  }

  // ==========================================
  // 5. ЗОБРАЖЕННЯ ТА PREVIEW З NUXT PAYLOAD
  // ==========================================
  const images = [];
  const preview = [];

  try {
    const nuxtDataRaw = $('#__NUXT_DATA__').html();
    if (nuxtDataRaw) {
      const nuxtData = JSON.parse(nuxtDataRaw);
      
      if (Array.isArray(nuxtData)) {
        nuxtData.forEach(item => {
          if (item && typeof item === 'object' && 'url' in item && 'isFragment' in item) {
            const urlIdx = item.url;
            const fragIdx = item.isFragment;

            const imgUrl = typeof urlIdx === 'number' ? nuxtData[urlIdx] : item.url;
            const resolvedFrag = typeof fragIdx === 'number' ? nuxtData[fragIdx] : fragIdx;

            if (typeof imgUrl === 'string' && imgUrl.startsWith('http')) {
              if (fragIdx === 16 || resolvedFrag === true) {
                addUnique(imgUrl, preview);
              } else if (fragIdx === 26 || resolvedFrag === false) {
                addUnique(imgUrl, images);
              } else {
                addUnique(imgUrl, images);
              }
            }
          }
        });
      }
    }
  } catch (e) {
    logLine("⚠️", `[book-ua] Помилка розбору __NUXT_DATA__: ${e.message}`);
  }

  // ==========================================
  // 6. ХЛІБНІ КРИХТИ ТА КАТЕГОРІЇ
  // ==========================================
  const breadcrumbs = [];
  const excludedCrumbs = ['Book.ua', 'Каталог книг', 'Books Catalog'];
  
  $('.breadcrumbs .breadcrumbs__item > a > span').each((_, el) => {
    const text = normSpace($(el).text());
    if (text && !excludedCrumbs.includes(text)) {
      addUnique(text, breadcrumbs);
    }
  });

  const categories = [];
  $('.product-category__content > .product-category__btn').each((_, el) => {
    const text = normSpace($(el).text());
    if (text) addUnique(text, categories);
  });

  // ==========================================
  // 7. ХАРАКТЕРИСТИКИ ТА ISBN (З РОЗУМНИМ РОЗДІЛЬНИКОМ)
  // ==========================================
  const chars = [];
  let rawIsbn = isbn || "";

  $('.product-features__content .product-features__item').each((_, el) => {
    const label = normSpace($(el).find('.product-features__label').text().replace(/:$/, ''));
    
    // Клонуємо елемент значення, щоб безпечно редагувати його HTML
    const valNode = $(el).find('.product-features__value').clone();
    
    // Вставляємо унікальний маркер ||| після кожного тегу та замість <br>
    valNode.find('a, span, li, p, div').after('|||');
    valNode.find('br').replaceWith('|||');

    // Отримуємо сирий текст, розбиваємо по маркеру
    const rawText = valNode.text();
    const value = rawText
      .split('|||')
      .map(s => normSpace(s))
      // Відкидаємо порожні елементи та кнопку "Всі автори"
      .filter(s => s && s.toLowerCase() !== 'всі автори' && s.toLowerCase() !== 'всі ілюстратори')
      .join(', '); // З'єднуємо красивою комою з пробілом
    
    if (label && value) {
      chars.push({ label, value });
      if (label.toUpperCase().includes('ISBN') || label.toUpperCase().includes('ШТРИХКОД')) {
        rawIsbn = value;
      }
    }
  });

  // Сувора дедуплікація характеристик
  const charMap = new Map();
  chars.forEach(it => charMap.set(`${it.label}::${it.value}`, it));
  const parsedIsbn = normalizeIsbn13(rawIsbn);

  // ==========================================
  // 8. ОПИС
  // ==========================================
  const description = normSpace($('.product-about .expand-text .expand-text__content .content-block').text());

  // ==========================================
  // 9. ФОРМУВАННЯ ОБ'ЄКТА
  // ==========================================
  const bookData = {
    Url: url,
    H1: normSpace($('h1.product__title').first().text()),
    SeoTitle: normSpace($('title').text()),
    SeoDescription: normSpace($('meta[name="description"]').attr('content')),
    ISBN: parsedIsbn,
    Price: finalPrice,
    OldPrice: finalOldPrice,
    Status: statusText,
    Description: description,
    Images: JSON.stringify(images),
    Preview: JSON.stringify(preview),
    Characteristics: JSON.stringify(Array.from(charMap.values())),
    Categories: JSON.stringify(categories),
    Breadcrumbs: JSON.stringify(breadcrumbs),
    ParsingDate: new Date().toISOString()
  };

  return bookData;
}