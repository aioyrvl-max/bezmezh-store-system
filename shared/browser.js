// browser.js (ESM)
// Централізоване налаштування Puppeteer та Selenium WebDriver

import puppeteer from "puppeteer";
import chrome from "selenium-webdriver/chrome.js";
import { Builder } from "selenium-webdriver";
import path from "path";
import { execSync } from "child_process";
import { fileURLToPath } from 'url';
import fs from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36";

/**
 * Знаходить фізичний шлях до завантаженого Chrome у нашій вічній папці.
 * Це обходить баг Puppeteer з ігноруванням змінних середовища.
 */
function getChromeExecutablePath(cacheDir) {
  if (!fs.existsSync(cacheDir)) return undefined;
  try {
    // Шукаємо точний шлях до файлу chrome-linux64
    const cmd = `find ${cacheDir} -type f -name "chrome" | grep "chrome-linux64" | head -n 1`;
    const foundPath = execSync(cmd).toString().trim();
    if (foundPath && fs.existsSync(foundPath)) {
      return foundPath;
    }
  } catch (e) {
    // Ігноруємо помилки пошуку
  }
  return undefined;
}

/**
 * Ініціалізує Puppeteer з автоматичним завантаженням Chrome у постійне сховище проекту
 */
export async function launchPuppeteer(headless = true, blockResources = true) {
  const persistentCacheDir = path.resolve(__dirname, '../.puppeteer-cache');
  process.env.PUPPETEER_CACHE_DIR = persistentCacheDir;

  // Функція для генерації конфігурації з вказанням прямого шляху до браузера
  const getLaunchConfig = (execPath) => ({
    headless: headless ? "new" : false,
    executablePath: execPath, // Якщо тут є шлях - Puppeteer використає його без питань
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-blink-features=AutomationControlled",
      "--disable-infobars",
      "--window-size=1280,800",
      "--disable-gpu",
      "--disable-dev-shm-usage"
    ],
    defaultViewport: null
  });

  let browser;
  // Спробуємо знайти шлях до браузера перед запуском
  let currentExecPath = getChromeExecutablePath(persistentCacheDir);

  try {
    // Пробуємо стандартний запуск
    browser = await puppeteer.launch(getLaunchConfig(currentExecPath));
  } catch (error) {
    // Якщо Chrome немає, завантажуємо його "на льоту"
    if (error.message.includes("Could not find Chrome") || error.message.includes("executablePath")) {
      console.log(`[Browser] ⚠️ Chrome не знайдено. Автоматично встановлюємо його у ${persistentCacheDir}...`);
      console.log(`[Browser] ⏳ Це займе близько хвилини (тільки при першому запуску). Будь ласка, зачекайте...`);
      
      try {
        // Запускаємо примусове завантаження
        execSync(`npx puppeteer browsers install chrome`, { 
          stdio: 'inherit',
          env: { ...process.env, PUPPETEER_CACHE_DIR: persistentCacheDir } 
        });
        
        // 🚨 КРИТИЧНИЙ ФІКС: Шукаємо новий шлях ПІСЛЯ скачування
        currentExecPath = getChromeExecutablePath(persistentCacheDir);
        
        if (!currentExecPath) {
            throw new Error(`Chrome було завантажено, але виконуваний файл не знайдено у ${persistentCacheDir}`);
        }

        console.log(`[Browser] ✅ Chrome успішно встановлено! Знайдений шлях: ${currentExecPath}`);
        // Запускаємо повторно, явно вказуючи знайдений абсолютний шлях
        browser = await puppeteer.launch(getLaunchConfig(currentExecPath));
      } catch (installError) {
        console.error("[Browser] ❌ Помилка автоматичного завантаження:", installError.message);
        throw installError;
      }
    } else {
      throw error; // Якщо помилка інша — прокидаємо її далі
    }
  }

  const createPage = async () => {
    const page = await browser.newPage();
    await page.setUserAgent(DEFAULT_USER_AGENT);
    
    if (blockResources) {
      await page.setRequestInterception(true);
      page.on("request", (req) => {
        const type = req.resourceType();
        if (["image", "stylesheet", "font", "media"].includes(type)) {
          req.abort();
        } else {
          req.continue();
        }
      });
    }
    return page;
  };

  return { browser, createPage };
}

/**
 * Ініціалізує Selenium WebDriver.
 */
export async function launchSelenium(headless = true) {
  const options = new chrome.Options();
  
  if (headless) {
    options.addArguments("--headless=new");
  }
  
  options.addArguments("--no-sandbox");
  options.addArguments("--disable-setuid-sandbox");
  options.addArguments("--disable-dev-shm-usage");
  options.addArguments("--window-size=1280,800");

  const driver = await new Builder()
    .forBrowser("chrome")
    .setChromeOptions(options)
    .build();

  return driver;
}