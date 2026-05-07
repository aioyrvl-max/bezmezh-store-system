Bezmezh Store System 📚

Автоматизована система управління асортиментом, ціноутворенням та синхронізацією даних для книгарні "Безмеж".
Система побудована на базі архітектури монорепозиторію (Node.js) і поєднує парсинг сайтів-донорів, агрегацію цін та інтеграцію зі SkyService і Google Sheets.

🏗 Архітектура

Проект розділений на ізольовані модулі (workspaces):

shared/ — спільне ядро. Містить підключення до бази даних (db.js), налаштування браузерів Puppeteer/Selenium (browser.js), взаємодію з Google Sheets (gsheets.js) та утиліти (utils.js).

parsers/ — папка з парсерами. Кожен сайт-донор має власну папку (наприклад, yakaboo, sens, book-ye). Модулі повністю ізольовані один від одного.

integrations/ — модулі для обміну даними між системою, Google Sheets та обліковою системою SkyService.

scripts/ — глобальні скрипти-оркестратори, які запускають масовий збір, перевірку або чистку по всіх модулях одразу.

data/ — локальні бази даних SQLite для кожного донора.

🔄 Життєвий цикл товару (Як це працює)

Процес актуалізації даних складається з кількох етапів:

Оновлення бази SkyService: npm run sync:sky-to-sheets — система заходить у SkyService, забирає залишки та ціни наявних книг і вивантажує їх у Google Sheets (аркуш source_urls).

Збір посилань (Collectors): npm run parse:global:links — парсери проходять по Sitemap сайтів-донорів і збирають нові посилання в локальну БД.

Перевірка посилань (Checkers): npm run check:global — система швидко відкриває зібрані посилання, перевіряє, чи це паперова книга, знаходить ISBN і відкидає сміття.

Синхронізація лінків:
npm run sync:global — зіставляє знайдені ISBN донорів з нашою таблицею source_urls і заповнює пусті клітинки.

Парсинг даних та цін (Parsers): npm run parse:global:books:stock — повноцінний парсинг товарів (ціни, статуси, фото, описи). Завдяки прапорцю stock система парсить ціни донорів тільки для тих книг, які фізично є у нас на залишку, що неймовірно економить час.

Агрегація ціни:
npm run agg:price-stock — система збирає всі розпаршені ціни конкурентів, розраховує оптимальну ціну продажу (наприклад, +30% від закупівлі, але не нижче конкурентів) і формує зведений прайс-лист.

💻 Головні команди (CLI)

Усі команди запускаються з кореневої папки проекту через термінал.

Глобальні команди (Оркестратори)

Ці команди керують відразу всіма донорами:

npm run parse:global:links — Зібрати всі нові посилання (Sitemaps) з усіх сайтів.

npm run check:global — Запустити "карусельну" перевірку нових лінків (пошук ISBN).

npm run parse:global:books — Оновити ціни та описи для усіх книг у таблиці.

npm run parse:global:books:stock — (Рекомендовано) Оновити ціни та описи тільки для книг, які є в наявності (SkyQuantity > 0).

Інтеграції (Синхронізація та Агрегація)

npm run sync:sky-to-sheets — Завантажити наявність та закупку зі SkyService у Google Sheets.

npm run sync:global — Синхронізувати знайдені посилання між базами SQLite та Google Sheets.

npm run agg:price-stock — Розрахувати остаточні ціни на основі конкурентів та оновити аркуш price_stock.

Утиліти для баз даних (SQLite)

npm run db:cleanup — Видалити з баз товари без валідного ISBN (відсіювання сміття).

npm run db:normalize — Привести всі таблиці до єдиного стандарту.

Команди для конкретного донора

Якщо потрібно оновити або протестувати лише один сайт (замість {donor} підставте назву, наприклад, yakaboo, sens, mbooks):

npm run parse:{donor}:links — Зібрати лінки.

npm run check:{donor} — Перевірити лінки (пошук ISBN).

npm run parse:{donor}:books — Запустити повний парсинг донора.

⚙️ Налаштування (.env)

Для коректної роботи у корені проекту має знаходитись файл .env із такими параметрами:

# ID вашої Google Таблиці
SHEET_ID=15uCS0smRECbFpwqOyBWiQc1CzXnKLbZAacEbS7KpJ7M
SHEET_NAME=source_urls

# Ключ сервісного акаунта Google (має лежати в корені)
GOOGLE_APPLICATION_CREDENTIALS=credentials.json

# Доступи до SkyService
SKY_LOGIN=ваш_телефон
SKY_PASSWORD=ваш_пароль
COMPANY_NAME=(ФОП Мудрицька) Книгарня-кав'ярня

# Посилання на склади SkyService
API_URL_1=[https://online.skyservice.pro/uk/api3/products/stock/](https://online.skyservice.pro/uk/api3/products/stock/)?...
API_URL_2=[https://online.skyservice.pro/uk/api3/products/stock/](https://online.skyservice.pro/uk/api3/products/stock/)?...

# Режим браузера (1 - невидимий, 0 - показувати вікно браузера)
HEADLESS=1

# Налаштування глобального парсера
START_DONOR_COL_IDX=8 
UPDATE_INTERVAL_HOURS=48


🧩 Як додати нового донора?

Додавання нового донора не ламає існуючий код. Детальна інструкція знаходиться у файлі docs/adding_new_donor.md.
Коротко:

Створити папку в parsers/.

Написати collector.js, checker.js, parser.js.

Додати скрипти в головний package.json.

Агрегатор цін (price-aggregator) підхопить нову базу автоматично!