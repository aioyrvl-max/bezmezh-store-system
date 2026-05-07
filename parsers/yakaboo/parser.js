// parsers/yakaboo/parser.js (ESM)
// Поєднання ваших DOM-селекторів та парсингу характеристик/зображень/прев'ю/цін із сирого HTML.
// Жодних резервних варіантів - сувора вибірка.

import * as cheerio from "cheerio";

export const CONFIG = { 
  id: "yakaboo", 
  dbName: "yakaboo.sqlite", 
  tableName: "yakabooBooks" 
};

// Допоміжна функція для уникнення дублікатів зображень
const addUniqueImage = (imageUrl, targetArray) => {
  const clean = String(imageUrl || '').trim();
  if (clean && !targetArray.includes(clean)) {
    targetArray.push(clean);
  }
};

// Розумний екстрактор JSON-масивів з сирого тексту сторінки
function extractJsonArray(html, key) {
  const searchStr = `"${key}":`;
  const startIdx = html.indexOf(searchStr);
  if (startIdx === -1) return [];

  const arrStart = html.indexOf('[', startIdx);
  if (arrStart === -1 || arrStart > startIdx + searchStr.length + 10) return [];

  let bracketCount = 0;
  let inString = false;
  let escapeNext = false;

  for (let i = arrStart; i < html.length; i++) {
    const char = html[i];
    if (escapeNext) { escapeNext = false; continue; }
    if (char === '\\') { escapeNext = true; continue; }
    if (char === '"') { inString = !inString; continue; }
    
    if (!inString) {
      if (char === '[') bracketCount++;
      else if (char === ']') {
        bracketCount--;
        if (bracketCount === 0) {
          const jsonStr = html.substring(arrStart, i + 1);
          try {
            return JSON.parse(jsonStr); // JSON.parse автоматично розкодовує \u002F у /
          } catch (e) {
            return [];
          }
        }
      }
    }
  }
  return [];
}

export async function parseData(url, isbn, page) {
  // 1. Змінні оголошуються локально і очищуються на кожній ітерації
  await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1500));

  // Отримуємо об'єкт response, щоб витягнути сирий HTML для цін та масивів фото
  const response = await page.goto(url, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });

  // Беремо "сирий" HTML (до того, як Vue.js його змінить)
  let rawHtml = "";
  try {
    rawHtml = await response.text();
  } catch (e) {}

  try {
    // Чекаємо типові селектори
    await Promise.race([
      page.waitForSelector('h1', { timeout: 15000 }),
      page.waitForSelector('.ui-shipment-status__text', { timeout: 15000 }),
    ]);
  } catch (e) {}

  const domHtml = await page.content();
  const $ = cheerio.load(domHtml);

  // ==========================================
  // 2. ЦІНА (ТІЛЬКИ з сирого HTML)
  // ==========================================
  const finalPriceMatch = rawHtml.match(/"original_final_price"\s*:\s*([\d.]+)/);
  const originalPriceMatch = rawHtml.match(/"original_price"\s*:\s*([\d.]+)/);

  let finalPrice = finalPriceMatch ? String(parseFloat(finalPriceMatch[1])) : "";
  let finalOldPrice = originalPriceMatch ? String(parseFloat(originalPriceMatch[1])) : "";

  // Якщо ціни однакові, значить знижки немає
  if (finalPrice && finalOldPrice && finalPrice === finalOldPrice) {
    finalOldPrice = "";
  }

  // 3. БАЗОВІ ДАНІ
  const bookData = {
    Url: url,
    ISBN: isbn || "",
    SeoTitle: $('title').text().trim(),
    
    // H1 з правильного селектора
    H1: $('h1 > .product-title-name').first().text().replace(/\s+/g, ' ').trim() || $('h1').first().text().replace(/\s+/g, ' ').trim(),
    
    SeoDescription: $('meta[name="description"]').attr('content')?.trim() || '',
    Breadcrumbs: [],
    Characteristics: [],
    Categories: [],
    Description: $('.description__content').text().trim() || $('#product-description').text().trim() || $('.description-content').text().trim(),
    Price: finalPrice,
    OldPrice: finalOldPrice,
    
    // Статус: якщо ціни немає, ставимо "Немає в наявності"
    Status: finalPrice ? ($('.ui-shipment-status__text').first().text().trim() || "В наявності") : "Немає в наявності",
    
    Images: [],
    Preview: [],
    ParsingDate: new Date().toISOString()
  };

  // Хлібні крихти
  $('.breadcrumbs-list').first().find('.breadcrumb-item a').each((i, el) => {
    bookData.Breadcrumbs.push($(el).text().trim());
  });
  if (bookData.Breadcrumbs.length === 0) {
    $('.breadcrumbs-list-item-link').each((i, el) => {
      const text = $(el).text().trim();
      if (text && !bookData.Breadcrumbs.includes(text)) bookData.Breadcrumbs.push(text);
    });
  }

  // ==========================================
  // 4. ЗОБРАЖЕННЯ (ТІЛЬКИ через productGallery)
  // ==========================================
  const productGallery = extractJsonArray(rawHtml, "productGallery");
  if (productGallery && productGallery.length > 0) {
    productGallery.forEach(item => {
      if (item.src) {
        addUniqueImage(item.src, bookData.Images);
      }
    });
  }

  // ==========================================
  // 5. ПРЕВ'Ю (ТІЛЬКИ через mediagallery_image)
  // ==========================================
  const mediaGalleryImage = extractJsonArray(rawHtml, "mediagallery_image");
  if (mediaGalleryImage && mediaGalleryImage.length > 0) {
    mediaGalleryImage.forEach(item => {
      if (item.image_url) {
        addUniqueImage(item.image_url, bookData.Preview);
      }
    });
  }

  // Категорії
  const categoriesObj = {};
  $('.category-options .option-list span').each((i, el) => {
    const cat = $(el).text().trim();
    if (cat) categoriesObj[cat] = true;
  });
  bookData.Categories = Object.keys(categoriesObj);

  // 6. ХАРАКТЕРИСТИКИ (на СИРОМУ HTML + DOM)
  const searchSource = rawHtml + domHtml; 
  const regex = /"attribute_label":"(.*?)","label":"(.*?)"/g;
  let match;
  const charMap = new Map();
  while ((match = regex.exec(searchSource)) !== null) {
    const lbl = match[1].trim();
    const val = match[2].trim();
    charMap.set(`${lbl}::${val}`, { label: lbl, value: val });
  }
  bookData.Characteristics = Array.from(charMap.values());

  // Серіалізація
  bookData.Images = JSON.stringify(bookData.Images);
  bookData.Preview = JSON.stringify(bookData.Preview);
  bookData.Categories = JSON.stringify(bookData.Categories);
  bookData.Characteristics = JSON.stringify(bookData.Characteristics);
  bookData.Breadcrumbs = JSON.stringify(bookData.Breadcrumbs);

  return bookData;
}