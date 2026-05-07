// parsers/mybookshelf/parser.js (ESM)
// Повний парсер MyBookshelf. Реалізовано вказані DOM-селектори, 
// обробку хлібних крихт та всі глобальні покращення екосистеми.
// Виправлено селектор зображень (враховано автовиправлення невалідного HTML).

import { Database } from "../../shared/db.js";
import { logLine, normSpace, digitsOnly, normalizeIsbn13 } from "../../shared/utils.js";
import * as cheerio from "cheerio";

export const CONFIG = { 
  id: "mybookshelf", 
  dbName: "mybookshelf.sqlite", 
  tableName: "mybookshelfBooks" 
};

// Допоміжна функція для уникнення дублікатів у масивах
function addUnique(item, arr) {
  const clean = String(item || '').trim();
  if (clean && !arr.includes(clean)) {
    arr.push(clean);
  }
}

export async function parseData(url, isbn, page) {
  // 1. Завантаження сторінки та перевірка коду відповіді (HTTP 404)
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const status = response ? response.status() : 0;

  // Очікуємо завантаження H1 або блоку з ціною
  await page.waitForSelector('h1, .price', { timeout: 15000 }).catch(() => {});

  const domHtml = await page.content();
  const $ = cheerio.load(domHtml);

  // ==========================================
  // 2. ПЕРЕВІРКА НА 404 АБО ПОМИЛКУ
  // ==========================================
  const pageTitle = $('title').text().toLowerCase();
  const isError = status >= 400 || pageTitle.includes('404') || pageTitle.includes('не знайдено');

  if (isError) {
    logLine("⚠️", `[mybookshelf] Сторінка недоступна (HTTP ${status} / 404). Затираємо ціни та статус... -> ${url}`);
    
    const db = new Database(CONFIG.dbName);
    await db.connect();
    await db.db.run(
      `UPDATE ${CONFIG.tableName} SET Price = '', OldPrice = '', Status = 'Немає в наявності', ParsingDate = ? WHERE Url = ?`,
      [new Date().toISOString(), url]
    );
    await db.close();
    
    return null; // Зупиняємо парсинг, щоб не втратити описи чи зображення
  }

  // ==========================================
  // 3. ЦІНИ ТА СТАТУС
  // ==========================================
  // Шукаємо за вказаними селекторами, але маємо резервний (без .price-block), 
  // якщо обгортка виявиться іншою.
  const newPriceText = $('.price-block > .price > span#pricesize').first().text() || $('.price > span#pricesize').first().text();
  const oldPriceText = $('.price-block > .price-old').first().text() || $('.price-old').first().text();

  const finalPrice = digitsOnly(newPriceText);
  const finalOldPrice = digitsOnly(oldPriceText);

  let statusText = normSpace($('.avail-block > .avail > span').text() || $('.avail > span').text()) || "В наявності";
  
  // Суворе правило: Немає ціни - немає в наявності
  if (!finalPrice) {
    statusText = "Немає в наявності";
  }

  // ==========================================
  // 4. ЗОБРАЖЕННЯ
  // ==========================================
  const images = [];
  
  // ВИПРАВЛЕНО: Прибрано жорстку прив'язку >, оскільки Cheerio автовиправляє 
  // невалідний HTML (<div class="my-gallery"><li...>) додаючи <ul>.
  $('.my-gallery li.item a, .my-gallery a').each((_, el) => {
    let href = $(el).attr('href');
    // Відсікаємо порожні або не-зображення
    if (href && href.match(/\.(jpg|jpeg|png|webp|gif)/i)) {
      if (href.startsWith('/')) href = 'https://mybookshelf.com.ua' + href;
      addUnique(href, images);
    }
  });

  // Резервний варіант для головного фото (на випадок, якщо воно не в .my-gallery)
  if (images.length === 0) {
    let mainImg = $('meta[itemprop="image"]').attr('content') || $('a[data-lightbox="roadtrip"]').first().attr('href');
    if (mainImg) {
      if (mainImg.startsWith('/')) mainImg = 'https://mybookshelf.com.ua' + mainImg;
      // Змінюємо /small/ на /big/ для мікророзмітки
      mainImg = mainImg.replace('/small/', '/big/');
      addUnique(mainImg, images);
    }
  }

  // ==========================================
  // 5. ХЛІБНІ КРИХТИ
  // ==========================================
  const breadcrumbs = [];
  const excludedCrumbs = ['Моя Книжкова Полиця', 'Каталог товарів'];
  
  // Селектор >a>span автоматично пропустить останній пункт (бо там немає <a>)
  $('ul.breadcrumbs > li > a > span').each((_, el) => {
    const text = normSpace($(el).text());
    if (text && !excludedCrumbs.includes(text)) {
      addUnique(text, breadcrumbs);
    }
  });

  // ==========================================
  // 6. ХАРАКТЕРИСТИКИ
  // ==========================================
  const chars = [];
  $('.charact-block > ul.charact > li').each((_, el) => {
    const spans = $(el).find('span');
    if (spans.length >= 2) {
      // Прибираємо двокрапку в кінці назви характеристики, якщо вона є
      const label = normSpace($(spans[0]).text().replace(/:$/, ''));
      const value = normSpace($(spans[1]).text());
      
      if (label && value) chars.push({ label, value });
    }
  });

  // Дедуплікація
  const charMap = new Map();
  chars.forEach(it => charMap.set(`${it.label}::${it.value}`, it));

  // ==========================================
  // 7. ISBN
  // ==========================================
  // Беремо з вказаного блоку, якщо немає — шукаємо в характеристиках
  let rawIsbn = isbn || normSpace($('.code-block > .code > span').text());
  
  if (!rawIsbn) {
    const charIsbn = Array.from(charMap.values()).find(c => c.label.toUpperCase().includes('ISBN'));
    if (charIsbn) rawIsbn = charIsbn.value;
  }
  
  const parsedIsbn = normalizeIsbn13(rawIsbn);

  // ==========================================
  // 8. ОПИС
  // ==========================================
  const description = normSpace($('.content-block').text());

  // ==========================================
  // 9. ФОРМУВАННЯ ОБ'ЄКТА
  // ==========================================
  const bookData = {
    Url: url,
    H1: normSpace($('h1').first().text()),
    SeoTitle: normSpace($('title').text()),
    SeoDescription: normSpace($('meta[name="description"]').attr('content')),
    ISBN: parsedIsbn,
    Price: finalPrice,
    OldPrice: finalOldPrice,
    Status: statusText,
    Description: description,
    Images: JSON.stringify(images),
    Preview: JSON.stringify([]), // MyBookshelf не має прев'ю PDF/фрагментів
    Characteristics: JSON.stringify(Array.from(charMap.values())),
    Categories: JSON.stringify([]),
    Breadcrumbs: JSON.stringify(breadcrumbs),
    ParsingDate: new Date().toISOString()
  };

  return bookData;
}