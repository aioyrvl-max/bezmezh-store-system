Інструкція: Додавання та видалення парсерів (донорів)

Цей документ описує, як додати новий сайт-донор до екосистеми bezmezh-store-system таким чином, щоб це не вплинуло на інші модулі, калькуляцію цін чи інтеграції.

🌟 Базовий принцип (Plug & Play)

Система побудована на незалежних воркспейсах. Жоден парсер не знає про існування іншого. Агрегатор даних та система ціноутворення шукають інформацію виключно за стандартизованою структурою таблиць у базі даних (по ключу ISBN).

Щоб видалити донора, достатньо просто:

Видалити його папку з parsers/.

Видалити його таблиці з бази даних (опціонально).

Система продовжить працювати без нього.

🛠 Крок 1: Створення структури нового донора

Для прикладу додамо донора nashformat.

Створіть нову папку в директорії парсерів: parsers/nashformat.

Створіть всередині файл package.json:

{
  "name": "@book-eco/parser-nashformat",
  "version": "1.0.0",
  "type": "module",
  "scripts": {
    "start:links": "node collector.js",
    "start:books": "node parser.js"
  },
  "dependencies": {
    "@book-eco/shared": "*"
  }
}


Після створення файлу обов'язково виконайте в корені проекту команду:
npm run install:all (або npm install), щоб система злінкувала спільне ядро (@book-eco/shared) з новим донором.

📥 Крок 2: Написання збирача посилань (Collector)

Створіть файл parsers/nashformat/collector.js.
Його єдина мета — знайти посилання на товари і передати їх у спільний модуль бази даних.

import { Database } from "@book-eco/shared/db.js";
import { launchPuppeteer } from "@book-eco/shared/browser.js";
// ... ваші імпорти для парсингу sitemap

async function main() {
  const db = new Database("books_data.sqlite");
  await db.connect();
  
  // 1. Обов'язково викликаємо створення стандартних таблиць!
  // Вказуємо унікальний префікс для таблиці товарів донора
  await db.ensureStandardTables("nashformatBooks");

  // 2. Логіка збору посилань (sitemap або пагінація)
  const links = ["[https://nashformat.ua/book1](https://nashformat.ua/book1)", "[https://nashformat.ua/book2](https://nashformat.ua/book2)"];

  // 3. Зберігаємо посилання (спільний метод сам відфільтрує дублі)
  const inserted = await db.insertNewUrls(links);
  console.log(`Додано нових посилань: ${inserted}`);
  
  await db.close();
}

main();


⚙️ Крок 3: Написання парсера товарів (Parser)

Створіть файл parsers/nashformat/parser.js.
Його мета — взяти необроблені посилання з бази, відкрити їх і зберегти стандартний набір даних.

Обов'язкове правило: Парсер має зберігати ціну як число або чистий рядок (без літер "грн"), і обов'язково знаходити ISBN. Без ISBN товар буде проігноровано агрегатором.

import { Database } from "@book-eco/shared/db.js";
import { launchPuppeteer } from "@book-eco/shared/browser.js";
import { normSpace, digitsOnly, normalizeIsbn13 } from "@book-eco/shared/utils.js";
import * as cheerio from "cheerio";

async function main() {
  const db = new Database("books_data.sqlite");
  await db.connect();
  
  // Отримуємо посилання, яких ще немає в таблиці 'nashformatBooks'
  const urlsToProcess = await db.getUnprocessedUrls("nashformatBooks", 50);

  const { browser, createPage } = await launchPuppeteer(true, true);

  for (const { Url } of urlsToProcess) {
    const page = await createPage();
    await page.goto(Url);
    const html = await page.content();
    const $ = cheerio.load(html);

    // Логіка парсингу сайту NashFormat...
    const isbnRaw = $('.isbn-selector').text();
    const priceRaw = $('.price-selector').text();
    
    const parsedData = {
      Url: Url,
      ISBN: normalizeIsbn13(isbnRaw), // Обов'язково нормалізуємо
      Price: digitsOnly(priceRaw),    // Залишаємо лише цифри
      SeoTitle: $('title').text(),
      // ... інші поля за стандартом
    };

    // Зберігаємо в таблицю NashFormat
    await db.saveBookData("nashformatBooks", parsedData);
    
    await page.close();
  }

  await browser.close();
  await db.close();
}

main();


🔗 Крок 4: Інтеграція в кореневий запуск

Щоб донором можна було керувати з кореня системи, додайте його в scripts кореневого package.json:

"scripts": {
  "parse:nashformat:links": "npm run start:links -w parsers/nashformat",
  "parse:nashformat:books": "npm run start:books -w parsers/nashformat"
}


🔄 Як працює Агрегація і чому вона не ламається?

Інтеграція зі SkyService або генерація зведеного прайсу працює за таким принципом:

Вона бере всі доступні таблиці в БД, які закінчуються на Books (або просто читає список активних таблиць).

Робить зведену вибірку (SQL UNION ALL), групуючи всі знайдені товари за ISBN.

Визначає мінімальну, максимальну чи медіанну ціну серед усіх донорів.

Якщо ви додаєте таблицю nashformatBooks, система під час наступного запуску автоматично підхопить її і додасть ціни NashFormat до загальної калькуляції. Якщо видаляєте — ціни перерахуються без цього донора. Ніяких правок у коді агрегатора робити не потрібно!