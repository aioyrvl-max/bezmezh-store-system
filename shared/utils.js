// shared/utils.js (ESM)
// Загальні допоміжні функції для всієї екосистеми

import axios from "axios";
import * as cheerio from "cheerio";

export function logLine(emoji, text) {
  const time = new Date().toLocaleString("uk-UA", { 
    day: "2-digit", month: "2-digit", year: "numeric", 
    hour: "2-digit", minute: "2-digit", second: "2-digit" 
  });
  console.log(`[${time}] ${emoji} ${text}`);
}

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function normSpace(str) {
  if (!str) return "";
  return str.replace(/\s+/g, " ").trim();
}

export function digitsOnly(str) {
  if (!str) return "";
  const d = str.replace(/[^\d.]/g, "");
  return d ? String(parseFloat(d)) : "";
}

export function normalizeIsbn13(val) {
  if (!val) return "";
  const d = val.replace(/\D/g, "");
  if (d.length === 13 && (d.startsWith("978") || d.startsWith("979"))) {
    return d;
  }
  return "";
}

/**
 * Універсальний парсер Sitemap.
 * Завантажує sitemap (або sitemap-index), знаходить усі <loc>.
 *
 * @param {string} url - URL до sitemap.xml
 * @param {Function} filterFn - Функція для фільтрації посилань (необов'язково)
 * @returns {Promise<string[]>} - Масив знайдених посилань
 */
export async function parseSitemap(url, filterFn = null) {
  try {
    const { data } = await axios.get(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36"
      },
      timeout: 45000
    });

    const $ = cheerio.load(data, { xmlMode: true });
    let links = [];

    $("loc").each((_, el) => {
      const loc = $(el).text().trim();
      if (loc) links.push(loc);
    });

    const isIndex = $("sitemapindex").length > 0;
    
    if (isIndex) {
      logLine("📂", `Знайдено Sitemap Index на ${links.length} файлів. Обробляємо вкладені...`);
      let allProductLinks = [];
      for (const childUrl of links) {
        const childLinks = await parseSitemap(childUrl, filterFn);
        allProductLinks = allProductLinks.concat(childLinks);
        await sleep(500); // Анти-бан пауза
      }
      return Array.from(new Set(allProductLinks));
    } else {
      if (filterFn) {
        links = links.filter(filterFn);
      }
      return Array.from(new Set(links));
    }

  } catch (error) {
    logLine("❌", `Помилка завантаження sitemap (${url}): ${error.message}`);
    return [];
  }
}