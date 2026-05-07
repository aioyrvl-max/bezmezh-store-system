// integrations/sky-to-sheets/index.js (ESM)
// Завантажує залишки та ціни зі SkyService і оновлює таблицю source_urls

import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "url";

// Явно вказуємо шлях до .env у корені монорепозиторію
const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

// Очищення тільки НАШИХ змінних оточення від прихованих символів \r (Windows CRLF).
const safeKeys = ["SHEET_ID", "GOOGLE_APPLICATION_CREDENTIALS", "SKY_LOGIN", "SKY_PASSWORD", "COMPANY_NAME", "SHEET_NAME"];
for (const key of safeKeys) {
  if (typeof process.env[key] === "string") {
    process.env[key] = process.env[key].replace(/[\r\n]+/g, "").trim();
  }
}
for (const key in process.env) {
  if (key.startsWith("API_URL_") && typeof process.env[key] === "string") {
    process.env[key] = process.env[key].replace(/[\r\n]+/g, "").trim();
  }
}

import { getSheetsClient, readRange, batchUpdateValues, appendRows } from "@book-eco/shared/gsheets.js";
import { launchSelenium } from "@book-eco/shared/browser.js";
import { logLine } from "@book-eco/shared/utils.js";
import { By } from "selenium-webdriver"; // Прибрали проблемний until

const COL_ISBN = 0;      
const COL_NAME = 1;      
const COL_ID = 2;        
const COL_PRICE = 3;     
const COL_PRICE_IN = 4;  
const COL_QTY = 5;       

const ORANGE_COLOR = { red: 1.0, green: 0.6, blue: 0.0 };

function mustEnv(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Відсутня змінна ${name} у файлі .env! Перевір корінь проекту.`);
  return v;
}

/**
 * Форматує ціну згідно з вимогами: 
 * - 0 стає порожнім рядком
 * - Роздільник стає комою для коректного відображення числа в Таблицях
 */
function formatPrice(val) {
  const n = Number(val);
  if (!n || n <= 0) return "";
  return String(n).replace(".", ",");
}

async function loginSkyService(driver) {
  logLine("🔑", "Авторизація в SkyService...");
  
  // Встановлюємо глобальне неявне очікування.
  // Тепер driver.findElement автоматично чекатиме до 15 секунд появи елемента!
  await driver.manage().setTimeouts({ implicit: 15000 });

  await driver.get("https://online.skyservice.pro/");
  
  const login = mustEnv("SKY_LOGIN");
  const password = mustEnv("SKY_PASSWORD");
  const company = mustEnv("COMPANY_NAME");

  const loginEl = await driver.findElement(By.id("person_login_input"));
  await loginEl.sendKeys(login);
  
  const authBtn = await driver.findElement(By.css("button.loginButton"));
  await authBtn.click();
  
  const passEl = await driver.findElement(By.id("pass"));
  await passEl.sendKeys(password);
  
  const enterBtn = await driver.findElement(By.css("button.enterButton"));
  await enterBtn.click();

  try {
    logLine("⏳", "Очікуємо завантаження списку компаній...");
    const companyXPath = `//*[contains(text(), "${company}")]`;
    const companyEl = await driver.findElement(By.xpath(companyXPath));
    await driver.sleep(1000);
    await companyEl.click();
    logLine("🏢", `Обрано компанію: ${company}`);
  } catch (e) {
    logLine("⚠️", `Компанію "${company}" не знайдено за текстом.`);
  }

  try {
    // Чекаємо завантаження дашборду
    await driver.sleep(5000);
  } catch (e) {
    logLine("⚠️", "Маркери дашборду не знайдено, але продовжуємо виконання...");
  }
  
  logLine("✅", "Успішна авторизація!");
}

async function fetchApiData(driver, url) {
  const cleanUrl = url.replace(/\\/g, "");
  await driver.get(cleanUrl);
  await driver.sleep(1000);

  try {
      // Завдяки implicit wait, він сам почекає появи <pre>
      const pre = await driver.findElement(By.css("pre"));
      const text = await pre.getText();
      return JSON.parse(text);
  } catch(e) {
      try {
         const body = await driver.findElement(By.css("body")).getText();
         return JSON.parse(body);
      } catch (e2) {
         logLine("⚠️", `Не вдалося розпарсити JSON з: ${cleanUrl}`);
         return null;
      }
  }
}

async function colorNewRows(sheets, sheetId, sheetName, startRowIndex, endRowIndex) {
  const sheetMeta = await sheets.spreadsheets.get({ spreadsheetId: sheetId });
  const sheet = sheetMeta.data.sheets.find(s => s.properties.title === sheetName);
  if (!sheet) return;

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: sheetId,
    requestBody: {
      requests: [{
        repeatCell: {
          range: {
            sheetId: sheet.properties.sheetId,
            startRowIndex: startRowIndex,
            endRowIndex: endRowIndex,
            startColumnIndex: 0,
            endColumnIndex: 6
          },
          cell: { userEnteredFormat: { backgroundColor: ORANGE_COLOR } },
          fields: "userEnteredFormat.backgroundColor"
        }
      }]
    }
  });
}

async function main() {
  logLine("🚀", "Запуск Етапу 1: SkyService -> Google Sheets");

  try {
    mustEnv("SKY_LOGIN");
    mustEnv("SHEET_ID");
  } catch (err) {
    logLine("❌", err.message);
    return;
  }

  let driver;
  try {
    const isHeadless = process.env.HEADLESS === "1";
    driver = await launchSelenium(isHeadless);
  } catch (err) {
      logLine("❌", `Помилка запуску браузера: ${err.message}`);
      return;
  }

  const sheets = await getSheetsClient();
  const sheetId = process.env.SHEET_ID;
  const sheetName = process.env.SHEET_NAME || "source_urls";

  try {
    await loginSkyService(driver);

    const apiUrls = Object.keys(process.env)
      .filter(k => k.startsWith("API_URL_"))
      .sort()
      .map(k => process.env[k]);

    logLine("📡", `Знайдено ${apiUrls.length} API точок для опитування.`);

    const agg = new Map();
    let skippedNonBooks = 0;

    for (const url of apiUrls) {
      logLine("📥", `Завантаження даних з API...`);
      const data = await fetchApiData(driver, url);
      
      let items = [];
      if (data && data.data && Array.isArray(data.data.items)) {
        items = data.data.items; 
      } else if (data && data.data && Array.isArray(data.data.data)) {
        items = data.data.data;  
      } else if (data && Array.isArray(data.items)) {
        items = data.items;
      } else if (data && Array.isArray(data)) {
        items = data;
      }

      for (const item of items) {
        let rawBarcode = "";
        if (Array.isArray(item.barcodes) && item.barcodes.length > 0) {
          rawBarcode = String(item.barcodes[0]).trim();
        } else if (item.barcode) {
          rawBarcode = String(item.barcode).trim();
        }
        
        if (!rawBarcode) continue;

        const cleanIsbn = rawBarcode.replace(/\D/g, "");
        const isRealBook = /^(978|979)\d{10}$/.test(cleanIsbn);
        
        if (!isRealBook) {
          skippedNonBooks++;
          continue;
        }

        const isbn = cleanIsbn;
        const current = agg.get(isbn) || { 
          name: item.nomenclatureName, 
          skyId: item.tPoinItemId || item.id,
          price: Number(item.price || 0), 
          priceIn: 0, 
          qty: 0 
        };

        current.qty += Number(item.quantity || 0);
        const inPrice = Number(item.priceIn || 0);
        if (inPrice > current.priceIn) {
          current.priceIn = inPrice;
        }

        agg.set(isbn, current);
      }
    }

    logLine("📊", `Відфільтровано некнижкових штрихкодів: ${skippedNonBooks}`);
    logLine("📊", `Оброблено валідних книжкових ISBN: ${agg.size}`);
    
    if (agg.size === 0) {
      logLine("⚠️", "Не знайдено жодної валідної книги з ISBN.");
      return;
    }

    logLine("📖", "Читання таблиці source_urls...");
    const rows = await readRange(sheets, sheetId, `${sheetName}!A:F`);
    const isbnToRow = new Map();

    for (let i = 1; i < rows.length; i++) {
      const isbnFromSheet = String(rows[i][COL_ISBN] || "").trim().replace(/\D/g, "");
      if (isbnFromSheet) isbnToRow.set(isbnFromSheet, i + 1);
    }

    const updates = [];
    const newRows = [];

    for (const [isbn, data] of agg.entries()) {
      const rowNum = isbnToRow.get(isbn);
      
      // Рядок зі значеннями для запису
      const rowValues = [
        isbn,
        data.name || "",
        data.skyId || "",
        formatPrice(data.price),   // Колонка D: SkyPrice
        formatPrice(data.priceIn), // Колонка E: PurchasePrice
        String(data.qty || 0)
      ];

      if (rowNum) {
        updates.push({
          range: `${sheetName}!A${rowNum}:F${rowNum}`,
          values: [rowValues]
        });
      } else {
        newRows.push(rowValues);
      }
    }

    if (updates.length > 0) {
      logLine("📤", `Оновлення ${updates.length} існуючих рядків...`);
      await batchUpdateValues(sheets, sheetId, updates);
    }

    if (newRows.length > 0) {
      logLine("➕", `Додавання ${newRows.length} нових товарів...`);
      const startRowIndex = rows.length; 
      await appendRows(sheets, sheetId, `${sheetName}!A:F`, newRows);
      await colorNewRows(sheets, sheetId, sheetName, startRowIndex, startRowIndex + newRows.length);
    }

    logLine("✅", "Етап 1 успішно завершено!");

  } catch (error) {
    logLine("❌", `Помилка: ${error.message}`);
  } finally {
    if(driver) {
        await driver.quit();
    }
  }
}

main();