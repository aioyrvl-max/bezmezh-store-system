// parsers/mbooks/parser.js (ESM)
// Повний парсер Mbooks. Витягує дані з Next.js Payload та бере характеристики 
// з блоку Attributes-module__... без натискання кнопок.

import { logLine, normSpace, digitsOnly } from "../../shared/utils.js";
import * as cheerio from "cheerio";

export const CONFIG = { 
  id: "mbooks", 
  dbName: "mbooks.sqlite", 
  tableName: "mbooksBooks" 
};

function extractSchema(html, schemaType) {
  let result = null;

  const $ = cheerio.load(html);
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const json = JSON.parse($(el).html());
      if (json['@type'] === schemaType) result = json;
      else if (Array.isArray(json)) {
        const found = json.find(i => i['@type'] === schemaType);
        if (found) result = found;
      }
    } catch(e) {}
  });

  if (result) return result;

  const chunks = html.split('__next_f.push(');
  for (const chunk of chunks) {
    if (chunk.includes(`\\"@type\\":\\"${schemaType}\\"`)) {
      const strMatch = chunk.match(/\[\d+,\s*"(.*?)"\]/);
      if (strMatch) {
        try {
          const unescaped = strMatch[1]
            .replace(/\\"/g, '"')
            .replace(/\\\\/g, '\\')
            .replace(/\\n/g, '');
          
          const searchStr = `{"@context":"https://schema.org","@type":"${schemaType}"`;
          const startIndex = unescaped.indexOf(searchStr);
          
          if (startIndex !== -1) {
            let braceCount = 0;
            let endIndex = -1;
            for (let i = startIndex; i < unescaped.length; i++) {
              if (unescaped[i] === '{') braceCount++;
              else if (unescaped[i] === '}') braceCount--;
              
              if (braceCount === 0) {
                endIndex = i + 1;
                break;
              }
            }
            if (endIndex !== -1) {
              return JSON.parse(unescaped.substring(startIndex, endIndex));
            }
          }
        } catch(e) {}
      }
    }
  }
  return {};
}

function addUnique(item, arr) {
  const clean = String(item || '').trim();
  if (clean && !arr.includes(clean)) arr.push(clean);
}

export async function parseData(url, isbn, page) {
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  
  let rawHtml = "";
  try {
    rawHtml = await response.text();
  } catch (e) {}

  await page.waitForSelector('h1, [class*="Attributes-module"], .product-features__row', { timeout: 15000 }).catch(() => {});

  const domHtml = await page.content();
  const $ = cheerio.load(domHtml);

  // 1. ВИТЯГУВАННЯ ДАНИХ ЗІ СХЕМ
  const productSchema = extractSchema(rawHtml, "Product");
  const breadcrumbSchema = extractSchema(rawHtml, "BreadcrumbList");

  // 2. ЗОБРАЖЕННЯ
  const images = [];
  if (Array.isArray(productSchema.image)) {
    productSchema.image.forEach(img => addUnique(img, images));
  } else if (typeof productSchema.image === 'string') {
    addUnique(productSchema.image, images);
  }

  // 3. ХЛІБНІ КРИХТИ
  const breadcrumbs = [];
  if (breadcrumbSchema.itemListElement && Array.isArray(breadcrumbSchema.itemListElement)) {
    breadcrumbSchema.itemListElement.forEach(item => {
      if (item.name) breadcrumbs.push(normSpace(item.name));
    });
  }
  if (breadcrumbs.length > 0) breadcrumbs.shift(); 

  // 4. ЦІНИ
  let newPrice = "";
  let oldPrice = "";

  if (productSchema) {
    const offerObj = Array.isArray(productSchema.offers) ? productSchema.offers[0] : (productSchema.offers || {});
    const high = offerObj.highPrice;
    const regular = productSchema.price ?? offerObj.price ?? offerObj.highPrice;

    if (regular) newPrice = digitsOnly(String(regular));
    if (high && String(high) !== String(regular)) {
      oldPrice = digitsOnly(String(high));
    }
  }

  // 5. ОПИС ТА СТАТУС
  const description = normSpace((productSchema.description || '').toString()) || 
                      normSpace($('meta[property="og:description"]').attr('content'));

  let status = "Немає в наявності"; 
  if (productSchema && productSchema.offers) {
    const offerObj = Array.isArray(productSchema.offers) ? productSchema.offers[0] : productSchema.offers;
    const availabilityRaw = offerObj.availability || '';
    const cleanStatus = availabilityRaw.replace(/^https?:\/\/schema\.org\//i, '').trim();
    
    if (cleanStatus === 'InStock') status = "В наявності";
    else if (cleanStatus === 'OutOfStock') status = "Немає в наявності";
  }

  if (!newPrice) status = "Немає в наявності";

  // ==========================================
  // 6. ХАРАКТЕРИСТИКИ ТА АВТОРИ (Нова логіка без кліків)
  // ==========================================
  let characteristics = [];

  // Парсинг нового блоку Attributes-module__...
  $('[class*="Attributes-module__"] > div, [class*="Attributes-module_"] > div').each((_, el) => {
    // Шукаємо прямі вкладені div (Label та Value)
    const divs = $(el).find('> div');
    if (divs.length >= 2) {
      const label = divs.eq(0).text().replace(/:$/, '').trim();
      const value = divs.eq(1).text().trim();
      if (label && value) characteristics.push({ label, value });
    }
  });

  // Резервний варіант (старий дизайн)
  if (characteristics.length === 0) {
    $('.product-features__row').each((_, el) => {
      const label = $(el).find('.product-features__cell--h, th').text().replace(/:$/, '').trim();
      const value = $(el).find('.product-features__cell:not(.product-features__cell--h), td').text().trim();
      if (label && value) characteristics.push({ label, value });
    });
  }

  // Розумний збір авторів (обхід аватарів з однією літерою, щоб не було "ККатлен")
  try {
    const authors = [];
    $('a[href*="/authors/"]').each((_, el) => {
      let name = "";
      const children = $(el).children();
      
      if (children.length > 0) {
        // Якщо є вкладені елементи (аватар + ім'я), беремо текст найдовшого блоку
        let longestText = "";
        children.each((_, child) => {
          const text = $(child).text().trim();
          if (text.length > longestText.length) longestText = text;
        });
        name = longestText;
      } else {
        // Якщо просто текст у посиланні
        name = $(el).text().trim();
      }

      if (name) authors.push(name);
    });
    
    const uniqueAuthors = Array.from(new Set(authors));

    if (uniqueAuthors.length > 0) {
      // Вичищаємо всі старі записи про авторів, щоб не було дублів
      characteristics = characteristics.filter(c => !c.label.toLowerCase().includes('автор'));
      
      // Записуємо чисті імена з лінків
      uniqueAuthors.forEach(authorName => {
        characteristics.push({ label: 'Автор', value: authorName });
      });
    }
  } catch (e) { /* no-op */ }

  // Дедуплікація характеристик (Map як у старому скрипті)
  const charMap = new Map();
  if (characteristics.length) {
    characteristics.forEach((it) => {
      charMap.set(`${it.label}::${it.value}`, it);
    });
    characteristics = Array.from(charMap.values());
  }

  // 7. ПРЕВ'Ю (Як у старому скрипті)
  const preview = [];
  try {
    const rx = /"(https?:\/\/[^"]*\/fragments\/[^"]+?)"/g;
    let m;
    while ((m = rx.exec(rawHtml)) !== null) {
      const cleanUrl = m[1].replace(/\\\\/g, '').replace(/\\/g, '');
      addUnique(cleanUrl, preview);
    }
  } catch (e) { /* no-op */ }

  // 8. ФОРМУВАННЯ ОБ'ЄКТА
  const bookData = {
    Url: url,
    H1: normSpace($('h1').text()),
    SeoTitle: normSpace($('title').text()),
    SeoDescription: description, 
    ISBN: isbn || Array.from(charMap.values()).find(c => c.label.toUpperCase().includes('ISBN'))?.value || "",
    Price: newPrice,
    OldPrice: oldPrice,
    Status: status,
    Description: description,
    Images: JSON.stringify(images),
    Preview: JSON.stringify(preview),
    Characteristics: JSON.stringify(characteristics),
    Breadcrumbs: JSON.stringify(breadcrumbs),
    ParsingDate: new Date().toISOString()
  };

  return bookData;
}