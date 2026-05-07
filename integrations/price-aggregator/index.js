// integrations/price-aggregator/index.js (ESM)
// Формує таблицю price_stock на основі source_urls та баз даних SQLite.
// Обчислює ціни, додає нотатки та підсвічує джерело формування ціни (червоним текстом).

import dotenv from "dotenv";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

const safeKeys = ["SHEET_ID", "MARKUP", "MIN_DISCOUNT"];
for (const key of safeKeys) {
  if (typeof process.env[key] === "string") {
    process.env[key] = process.env[key].replace(/[\r\n]+/g, "").trim();
  }
}

import { getSheetsClient, readRange } from "../../shared/gsheets.js";
import { logLine, normalizeIsbn13 } from "../../shared/utils.js";
import { Database } from "../../shared/db.js";

const SHEET_ID = process.env.SHEET_ID;
const MARKUP = process.env.MARKUP ? parseFloat(process.env.MARKUP) : 0.30;       // Беремо з .env або 30% націнка
const MIN_DISCOUNT = process.env.MIN_DISCOUNT ? parseFloat(process.env.MIN_DISCOUNT) : 0.05; // Беремо з .env або 5% мінімальна різниця

function parsePriceSafe(val) {
  if (val === "" || val === null || val === undefined) return "";
  const cleaned = String(val).replace(/,/g, ".").replace(/[^\d.]/g, "");
  const parsed = parseFloat(cleaned);
  return isNaN(parsed) ? "" : parsed;
}

function parseIntSafe(val) {
  if (val === undefined || val === null || val === "") return "";
  // Дозволяємо цифри та знак мінуса (щоб від'ємні залишки не губили мінус)
  const d = String(val).replace(/[^\d-]/g, "");
  const parsed = parseInt(d, 10);
  return isNaN(parsed) ? "" : parsed;
}

function createCell(val, type = 'string', options = {}) {
  const cell = { userEnteredFormat: { textFormat: {} } };
  
  if (val === "" || val === null || val === undefined) {
    cell.userEnteredValue = { stringValue: "" };
  } else if (type === 'number') {
    cell.userEnteredValue = { numberValue: Number(val) };
  } else {
    cell.userEnteredValue = { stringValue: String(val) };
  }

  if (options.note) cell.note = String(options.note);
  if (options.textColor) cell.userEnteredFormat.textFormat.foregroundColor = options.textColor;
  if (options.bgColor) cell.userEnteredFormat.backgroundColor = options.bgColor;
  if (options.bold) cell.userEnteredFormat.textFormat.bold = true;

  return cell;
}

// Функція для розрахунку кольору клітинки донора
function getCompetitorColor(compPrice, finalPrice, status, isBezmezh) {
  if (status === 'OutOfStock' || !compPrice) return { textColor: {red:0.6, green:0.6, blue:0.6}, bgColor: {red:1, green:1, blue:1} };
  
  // Якщо це не Bezmezh і ціна конкурента стала джерелом для фінальної ціни
  if (!isBezmezh && (!finalPrice || Math.round(compPrice) === finalPrice)) {
    // Рівна ціна (ДЖЕРЕЛО) -> світло-світло зелений фон, ЧЕРВОНИЙ ТЕКСТ
    return { textColor: {red:1, green:0, blue:0}, bgColor: {red: 0.9, green: 1.0, blue: 0.9} }; 
  }

  // Інакше розраховуємо звичайний градієнт
  const diff = Math.abs(compPrice - finalPrice) / finalPrice;
  const intensity = Math.min(diff / 0.3, 1); 

  if (compPrice < finalPrice) {
    // Конкурент ДЕШЕВШИЙ -> Помаранчевий (але текст звичайний)
    return { 
      textColor: {red:0, green:0, blue:0}, 
      bgColor: { red: 1.0, green: 0.95 - (0.35 * intensity), blue: 0.8 - (0.8 * intensity) } 
    };
  } else {
    // Конкурент ДОРОЖЧИЙ -> Зелений (але текст звичайний)
    return { 
      textColor: {red:0, green:0, blue:0}, 
      bgColor: { red: 0.85 - (0.4 * intensity), green: 1.0, blue: 0.85 - (0.4 * intensity) } 
    };
  }
}

async function main() {
  logLine("🚀", "Старт Глобального агрегатора цін...");
  const sheets = await getSheetsClient();

  const spreadsheet = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID });
  const sheetPriceStock = spreadsheet.data.sheets.find(s => s.properties.title === 'price_stock');
  if (!sheetPriceStock) return logLine("❌", "Аркуш price_stock не знайдено!");
  const sheetId = sheetPriceStock.properties.sheetId;

  // ==========================================
  // 1. ЧИТАННЯ source_urls
  // ==========================================
  logLine("📖", "Читання бази source_urls...");
  const sourceRows = await readRange(sheets, SHEET_ID, 'source_urls!A:Z');
  if (!sourceRows || sourceRows.length < 2) return logLine("❌", "source_urls порожня.");

  const sourceHeaders = sourceRows[0];
  const activeDonors = [];
  
  for (let i = 8; i < sourceHeaders.length; i++) {
    const id = sourceHeaders[i]?.trim();
    if (id && !/^\d+$/.test(id)) {
      let tableName = id.includes("-") ? id.replace(/-([a-z])/g, g => g[1].toUpperCase()) + "Books" : id + "Books";
      if (id === 'book-ye') tableName = 'bookYeBooks';
      if (id === 'book-ua') tableName = 'bookUaBooks';
      
      activeDonors.push({ id, dbName: `${id}.sqlite`, tableName });
    }
  }

  // ==========================================
  // 2. МАПІНГ СТАТУСІВ (stock_statuses)
  // ==========================================
  logLine("📖", "Завантаження stock_statuses...");
  let statusRows = await readRange(sheets, SHEET_ID, 'stock_statuses!A:Z');
  if (!statusRows || statusRows.length === 0) statusRows = [["Canonical"]];
  
  const statusHeaders = statusRows[0];
  const statusMap = {}; 
  const unmappedStatuses = {};
  
  activeDonors.forEach(d => {
    statusMap[d.id] = {};
    unmappedStatuses[d.id] = new Set();
  });

  const cleanDomain = (str) => str.replace(/\.(com\.ua|ua|in\.ua|store)$/, '').trim();

  for (let r = 1; r < statusRows.length; r++) {
    const canonical = statusRows[r][0]?.trim(); 
    if (!canonical) continue;
    
    for (let c = 1; c < statusHeaders.length; c++) {
      const localStatus = statusRows[r][c]?.trim().toLowerCase();
      const rawHeader = statusHeaders[c]?.trim();
      
      if (localStatus && rawHeader) {
        const headerId = cleanDomain(rawHeader); 
        if (statusMap[headerId]) {
          statusMap[headerId][localStatus] = canonical;
        }
      }
    }
  }

  // ==========================================
  // 3. ЗАВАНТАЖЕННЯ ДАНИХ З БД
  // ==========================================
  logLine("🗄️", "Завантаження та обробка баз даних...");
  const dbData = {}; 
  
  for (const donor of activeDonors) {
    dbData[donor.id] = {};
    const dbPath = path.resolve(__dirname, "../../data", donor.dbName);
    
    if (fs.existsSync(dbPath)) {
      const db = new Database(donor.dbName);
      try {
        await db.connect();
        const books = await db.db.all(`SELECT Url, ISBN, Price, OldPrice, Status, Characteristics, ParsingDate FROM ${donor.tableName}`);
        
        books.forEach(b => {
          if (!b.ISBN) return;
          
          let mappedStatus = "OutOfStock"; 
          const rawStatus = (b.Status || "").trim();
          
          if (rawStatus !== "") {
             const rawLower = rawStatus.toLowerCase();
             if (statusMap[donor.id] && statusMap[donor.id][rawLower]) {
               mappedStatus = statusMap[donor.id][rawLower];
             } else {
               unmappedStatuses[donor.id].add(rawStatus);
             }
          }

          dbData[donor.id][b.ISBN] = {
            url: b.Url,
            price: parsePriceSafe(b.Price),
            oldPrice: parsePriceSafe(b.OldPrice),
            rawStatus: rawStatus || "N/A",
            canonicalStatus: mappedStatus,
            chars: b.Characteristics, 
            date: (b.ParsingDate || "").split("T")[0]
          };
        });
      } catch (e) {
        // silent skip
      }
      await db.close();
    }
  }

  // ==========================================
  // 4. ОСНОВНИЙ ЦИКЛ ОБРОБКИ
  // ==========================================
  logLine("⚙️", "Обчислення цін та форматування...");
  const allRowsData = [];
  const headerRow = [];
  
  const HEADERS = ["ISBN", "SkyName", "Автор", "Видавництво", "SkyID", "SkyPrice", "PurchasePrice", "SkyQuantity", "Price", "SpecPrice", "BasePrice", "FinalPrice"];
  HEADERS.forEach(h => headerRow.push(createCell(h, 'string', { bold: true, bgColor: {red:0.9, green:0.9, blue:0.9} })));
  
  activeDonors.forEach(d => headerRow.push(createCell(d.id, 'string', { bold: true, bgColor: {red:0.8, green:0.9, blue:1.0} })));
  allRowsData.push({ values: headerRow });

  for (let i = 1; i < sourceRows.length; i++) {
    const srcRow = sourceRows[i];
    const isbn = normalizeIsbn13(srcRow[0]);
    if (!isbn) continue;

    const skyName = srcRow[1] || "";
    const skyId = parseIntSafe(srcRow[2]);
    const skyPrice = parsePriceSafe(srcRow[3]);
    const purchasePrice = parsePriceSafe(srcRow[4]);
    const skyQuantity = parseIntSafe(srcRow[5]);

    let globalAuthor = "", globalPublisher = "";
    for (const donor of activeDonors) {
      if (globalAuthor && globalPublisher) break;
      const dData = dbData[donor.id]?.[isbn];
      if (dData && dData.chars) {
        try {
          const charsArr = JSON.parse(dData.chars);
          if (!globalAuthor) globalAuthor = charsArr.find(c => c.label.toLowerCase().includes('автор'))?.value || "";
          if (!globalPublisher) globalPublisher = charsArr.find(c => c.label.toLowerCase().includes('видавництво'))?.value || "";
        } catch(e) {}
      }
    }

    let basePrice = purchasePrice > 0 ? Math.round(purchasePrice * (1 + MARKUP)) : "";
    let finalPrice = basePrice;
    let price = "";
    let specPrice = "";

    let minInStockCompetitor = null;
    let maxOverallCompetitor = 0;

    // Збираємо дані конкурентів (ігноруємо bezmezh для розрахунків)
    for (const d of activeDonors) {
      if (d.id === "bezmezh") continue; // bezmezh лише для інформації
      
      const dData = dbData[d.id]?.[isbn];
      if (!dData) continue;

      const maxVal = Math.max(dData.price || 0, dData.oldPrice || 0);
      if (maxVal > maxOverallCompetitor) maxOverallCompetitor = maxVal;

      if (dData.price > 0 && dData.canonicalStatus === "InStock") {
        if (minInStockCompetitor === null || dData.price < minInStockCompetitor) {
          minInStockCompetitor = dData.price;
        }
      }
    }

    // Обчислюємо фінальні ціни
    if (basePrice !== "") {
      if (minInStockCompetitor !== null && minInStockCompetitor > basePrice) {
        finalPrice = Math.round(minInStockCompetitor);
      }
      
      if (maxOverallCompetitor > finalPrice * (1 + MIN_DISCOUNT)) {
        price = Math.round(maxOverallCompetitor); 
        specPrice = finalPrice;                   
      } else {
        price = finalPrice;                       
        specPrice = "";
      }
    }

    const rowCells = [];
    rowCells.push(createCell(isbn));
    rowCells.push(createCell(skyName));
    rowCells.push(createCell(globalAuthor));
    rowCells.push(createCell(globalPublisher));
    rowCells.push(createCell(skyId, 'number'));
    rowCells.push(createCell(skyPrice, 'number'));
    rowCells.push(createCell(purchasePrice, 'number'));
    rowCells.push(createCell(skyQuantity, 'number'));
    rowCells.push(createCell(price, 'number'));
    rowCells.push(createCell(specPrice, 'number'));

    // Підсвічуємо BasePrice червоним текстом, якщо він є джерелом для FinalPrice (не перебитий конкурентом)
    const isBasePriceSource = basePrice !== "" && basePrice === finalPrice;
    rowCells.push(createCell(basePrice, 'number', isBasePriceSource ? { textColor: { red: 1, green: 0, blue: 0 } } : {}));

    // Фінальна ціна завжди жирним
    rowCells.push(createCell(finalPrice, 'number', { bold: true }));

    // Додаємо клітинки донорів з відповідним розфарбуванням
    for (const donor of activeDonors) {
      const dData = dbData[donor.id]?.[isbn];
      const isBezmezh = (donor.id === "bezmezh");
      
      if (dData && dData.url) {
        // Якщо ціна > 0, показуємо ціну, інакше порожньо
        const displayVal = dData.price > 0 ? dData.price : "";
        const cellType = dData.price > 0 ? 'number' : 'string';
        
        const noteText = `Ціна: ${dData.price || '-'}\n` +
                         `Стара ціна: ${dData.oldPrice || '-'}\n` +
                         `Статус: ${dData.rawStatus}\n` +
                         `Дата: ${dData.date}\n` +
                         `URL: ${dData.url}`;
                         
        const colors = getCompetitorColor(dData.price, finalPrice, dData.canonicalStatus, isBezmezh);
        
        rowCells.push(createCell(displayVal, cellType, { 
          note: noteText, 
          textColor: colors.textColor, 
          bgColor: colors.bgColor 
        }));
      } else {
        rowCells.push(createCell(""));
      }
    }

    allRowsData.push({ values: rowCells });
  }

  // ==========================================
  // 5. ЗАПИС У GOOGLE SHEETS
  // ==========================================
  logLine("📤", `Підготовка до запису ${allRowsData.length} рядків у price_stock...`);
  
  try {
    const neededRows = allRowsData.length + 10; 
    const currentRows = sheetPriceStock.properties.gridProperties.rowCount;

    if (currentRows < neededRows) {
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId: SHEET_ID,
        requestBody: {
          requests: [{
            updateSheetProperties: {
              properties: {
                sheetId: sheetId,
                gridProperties: { rowCount: neededRows, columnCount: Math.max(sheetPriceStock.properties.gridProperties.columnCount, headerRow.length + 5) }
              },
              fields: "gridProperties(rowCount,columnCount)"
            }
          }]
        }
      });
    }

    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: SHEET_ID,
      requestBody: {
        requests: [
          {
            updateCells: { 
              range: { sheetId: sheetId, startRowIndex: 0, endRowIndex: neededRows },
              fields: "userEnteredValue,userEnteredFormat,note"
            }
          },
          {
            updateCells: { 
              start: { sheetId: sheetId, rowIndex: 0, columnIndex: 0 },
              rows: allRowsData,
              fields: "userEnteredValue,userEnteredFormat.backgroundColor,userEnteredFormat.textFormat.foregroundColor,userEnteredFormat.textFormat.bold,note"
            }
          }
        ]
      }
    });

    logLine("📝", "Запис невідомих статусів у unmapped_statuses...");
    const unmappedRows = [activeDonors.map(d => d.id)];
    let maxUnmappedCount = 0;
    activeDonors.forEach(d => {
      if (unmappedStatuses[d.id].size > maxUnmappedCount) maxUnmappedCount = unmappedStatuses[d.id].size;
    });

    for (let r = 0; r < maxUnmappedCount; r++) {
      const row = [];
      activeDonors.forEach(d => {
        const arr = Array.from(unmappedStatuses[d.id]);
        row.push(arr[r] || "");
      });
      unmappedRows.push(row);
    }

    await sheets.spreadsheets.values.update({
      spreadsheetId: SHEET_ID,
      range: 'unmapped_statuses!A:Z',
      valueInputOption: "USER_ENTERED",
      requestBody: { values: unmappedRows.concat(new Array(50).fill(new Array(activeDonors.length).fill(""))) }
    });

    logLine("✅", "Агрегація завершена успішно.");
  } catch (e) {
    logLine("❌", `Помилка запису в Google Sheets: ${e.message}`);
  }
}

main().catch(e => logLine("❌", `Критична помилка: ${e.message}`));