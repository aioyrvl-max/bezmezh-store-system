// shared/db.js (ESM)
// Центр управління базами даних. Автоматично виправляє структуру та забезпечує стабільність.

import sqlite3 from "sqlite3";
import { open } from "sqlite";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "../");

export class Database {
  constructor(dbName) {
    const dbPath = path.resolve(ROOT_DIR, "data");
    if (!fs.existsSync(dbPath)) {
      fs.mkdirSync(dbPath, { recursive: true });
    }
    this.dbFile = path.join(dbPath, dbName);
    this.db = null;
  }

  async connect() {
    this.db = await open({
      filename: this.dbFile,
      driver: sqlite3.Database
    });
    await this.db.exec("PRAGMA journal_mode = WAL;");
    await this.db.exec("PRAGMA synchronous = NORMAL;");
    return this.db;
  }

  /**
   * Створює або лагодить структуру таблиць.
   */
  async ensureStandardTables(tableName) {
    if (!this.db) await this.connect();

    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS Urls (
        Url TEXT PRIMARY KEY,
        UrlType TEXT,
        UrlAddDate TEXT
      );
    `);

    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS ${tableName} (
        Url TEXT PRIMARY KEY,
        Images TEXT,
        ISBN TEXT,
        SeoTitle TEXT,
        SeoDescription TEXT,
        H1 TEXT,
        Breadcrumbs TEXT,
        Description TEXT,
        Price TEXT,
        OldPrice TEXT,
        Status TEXT,
        ParsingDate TEXT,
        Characteristics TEXT,
        Categories TEXT,
        Preview TEXT
      );
    `);

    // Авто-міграція колонок
    const columns = await this.db.all(`PRAGMA table_info(${tableName})`);
    const colNames = columns.map(c => c.name);
    
    const requiredCols = {
      'Characteristics': 'TEXT', 'Categories': 'TEXT', 'Preview': 'TEXT',
      'Images': 'TEXT', 'Description': 'TEXT', 'Status': 'TEXT'
    };

    for (const [col, type] of Object.entries(requiredCols)) {
      if (!colNames.includes(col)) {
        await this.db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${col} ${type};`);
      }
    }

    await this.db.exec(`CREATE INDEX IF NOT EXISTS idx_${tableName}_isbn ON ${tableName}(ISBN);`);
  }

  /**
   * Отримує посилання для парсингу.
   * Створює безперервну карусель: бере нові посилання, а потім найстаріші розпарсені (для актуалізації).
   */
  async getUnprocessedBooks(tableName, limit = 50) {
    if (!this.db) await this.connect();
    return await this.db.all(`
      SELECT u.Url 
      FROM Urls u
      LEFT JOIN ${tableName} b ON u.Url = b.Url
      WHERE u.UrlType = 'book' 
      ORDER BY b.ParsingDate ASC NULLS FIRST
      LIMIT ?
    `, [limit]);
  }

  /**
   * Зберігає повний об'єкт даних книги
   */
  async saveBookData(tableName, data) {
    if (!this.db) await this.connect();
    const keys = Object.keys(data);
    const placeholders = keys.map(() => '?').join(',');
    
    // INSERT OR REPLACE тут безпечний, бо ми передаємо ПОВНИЙ об'єкт з усіма полями
    await this.db.run(`
      INSERT OR REPLACE INTO ${tableName} (${keys.join(',')}) 
      VALUES (${placeholders})
    `, Object.values(data));
  }

  /**
   * Нормалізація та чистка (Етап 3/Синхронізація)
   */
  async normalizeDatabase(tableName, allowedIsbns = []) {
    if (!this.db) await this.connect();
    await this.ensureStandardTables(tableName);
    
    try {
      await this.db.exec("BEGIN TRANSACTION;");
      
      // Видаляємо лише явне сміття без ISBN
      await this.db.run(`DELETE FROM ${tableName} WHERE ISBN IS NULL OR length(ISBN) < 10`);

      // ВИПРАВЛЕНО: Прибрано руйнівний блок, який стирав всі поля на NULL,
      // якщо ISBN не було в масиві allowedIsbns. Тепер дані безпечно зберігаються.

      await this.db.run(`UPDATE Urls SET UrlType = 'not_book' WHERE UrlType = 'book' AND Url NOT IN (SELECT Url FROM ${tableName})`);
      await this.db.run(`UPDATE Urls SET UrlType = 'book' WHERE Url IN (SELECT Url FROM ${tableName})`);

      await this.db.exec("COMMIT;");
      await this.db.exec("VACUUM;");
    } catch (e) {
      await this.db.exec("ROLLBACK;").catch(() => {});
    }
  }

  async insertNewUrls(urls) {
    if (!this.db) await this.connect();
    if (!urls || urls.length === 0) return 0;
    let inserted = 0;
    const now = new Date().toISOString();
    await this.db.exec("BEGIN TRANSACTION");
    try {
      const stmt = await this.db.prepare("INSERT OR IGNORE INTO Urls (Url, UrlAddDate) VALUES (?, ?)");
      for (const url of urls) {
        const result = await stmt.run(url, now);
        if (result.changes > 0) inserted++;
      }
      await stmt.finalize();
      await this.db.exec("COMMIT");
    } catch (e) {
      await this.db.exec("ROLLBACK").catch(() => {});
      throw e;
    }
    return inserted;
  }

  /**
   * Швидке оновлення ISBN без пошкодження інших полів (Виправлено)
   */
  async quickUpdateBook(tableName, url, isbn) {
    if (!this.db) await this.connect();
    const now = new Date().toISOString();
    
    await this.db.run(`INSERT OR IGNORE INTO Urls (Url, UrlType, UrlAddDate) VALUES (?, 'book', ?)`, [url, now]);
    
    // БЕЗПЕЧНЕ ОНОВЛЕННЯ: Якщо запис існує, ми робимо UPDATE тільки поля ISBN. 
    // Якщо не існує - робимо INSERT нового рядка. 
    // Це захищає розпаршені дані (ціни, фото, характеристики) від обнулення.
    const exists = await this.db.get(`SELECT Url FROM ${tableName} WHERE Url = ?`, [url]);
    
    if (exists) {
      await this.db.run(`UPDATE ${tableName} SET ISBN = ? WHERE Url = ?`, [isbn, url]);
    } else {
      await this.db.run(`INSERT INTO ${tableName} (Url, ISBN, ParsingDate) VALUES (?, ?, ?)`, [url, isbn, now]);
    }
  }

  async close() {
    if (this.db) {
      await this.db.close();
      this.db = null;
    }
  }
}