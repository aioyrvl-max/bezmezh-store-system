import express from 'express';
import { spawn } from 'child_process';
import { Server } from 'socket.io';
import http from 'http';
import path from 'path';
import fs from 'fs';
import sqlite3 from 'sqlite3';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

let logsCache = [];
let activeCmd = null;
let currentProcess = null;

const donors = ['book-ye', 'yakaboo', 'knigoland', 'sens', 'mbooks', 'alpacabooks', 'book-ua', 'umnichka', 'mybookshelf'];

// Рекурсивний пошук БД (вирішує проблему "Немає БД")
function searchDatabaseRecursively(dir, donor, depth = 0) {
    if (depth > 2) return null; 
    if (!fs.existsSync(dir)) return null;
    const regex = new RegExp(`^${donor}\\.(db|sqlite)$`, 'i');

    try {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
            if (entry.isDirectory()) {
                const found = searchDatabaseRecursively(path.join(dir, entry.name), donor, depth + 1);
                if (found) return found;
            } else if (entry.isFile() && regex.test(entry.name)) {
                return path.join(dir, entry.name);
            }
        }
    } catch (e) {}
    return null;
}

function findDatabasePath(donor) {
    const possibleRoots = [
        path.resolve(__dirname, '../../data'),
        path.resolve(process.cwd(), 'data'),
        path.resolve(__dirname, '../../parsers')
    ];
    for (const rootDir of possibleRoots) {
        const found = searchDatabaseRecursively(rootDir, donor);
        if (found) return found;
    }
    return null;
}

async function getStats() {
    const stats = {};
    for (const donor of donors) {
        const dbPath = findDatabasePath(donor);
        if (dbPath) {
            try {
                const sizeBytes = fs.statSync(dbPath).size;
                const sizeMB = (sizeBytes / (1024 * 1024)).toFixed(2);
                if (sizeBytes === 0) {
                    stats[donor] = 'Порожня (0 MB)';
                    continue;
                }
                const db = new sqlite3.Database(dbPath, sqlite3.OPEN_READONLY);
                stats[donor] = await new Promise((resolve) => {
                    let isResolved = false;
                    const timer = setTimeout(() => {
                        if (!isResolved) { isResolved = true; resolve(`${sizeMB} MB (Зайнята)`); db.close(); }
                    }, 1500);

                    db.get("SELECT COUNT(*) as count FROM books", (err, row) => {
                        if (!isResolved) {
                            isResolved = true; clearTimeout(timer);
                            resolve(err ? `${sizeMB} MB` : `${row.count} книг | ${sizeMB} MB`);
                            db.close();
                        }
                    });
                });
            } catch (error) { stats[donor] = 'Помилка читання БД'; }
        } else { stats[donor] = 'Немає БД'; }
    }
    return stats;
}

function addLog(msg) {
    const cleanMsg = msg.replace(/^(?:\[\d{1,2}:\d{2}:\d{2}(?:\s*[AP]M)?\]\s*|\[\d{2}\.\d{2}\.\d{4},\s*\d{2}:\d{2}:\d{2}\]\s*)+/i, '').trim();
    const options = { timeZone: 'Europe/Kyiv' };
    const kievTime = new Date(new Date().toLocaleString('en-US', options));
    
    const day = String(kievTime.getDate()).padStart(2, '0');
    const month = String(kievTime.getMonth() + 1).padStart(2, '0');
    const h = String(kievTime.getHours()).padStart(2, '0');
    const m = String(kievTime.getMinutes()).padStart(2, '0');
    const s = String(kievTime.getSeconds()).padStart(2, '0');
    
    const entry = `[${day}.${month} ${h}:${m}:${s}] ${cleanMsg}`;
    logsCache.push(entry);
    if (logsCache.length > 500) logsCache.shift();
    io.emit('console', entry);
}

io.on('connection', async (socket) => {
    socket.emit('init', { logs: logsCache, activeCmd, stats: await getStats() });
});

app.get('/run/:cmd', (req, res) => {
    if (activeCmd) return res.status(400).send('Зайнято');
    activeCmd = req.params.cmd;
    io.emit('status-change', { activeCmd });
    
    addLog(`🚀 Запуск: npm run ${activeCmd}`);
    currentProcess = spawn('npm', ['run', activeCmd], { 
        cwd: path.join(__dirname, '../../'),
        shell: true,
        // ФІКС ПАМ'ЯТІ: Даємо процесу 4 ГБ замість стандартних 1.5 ГБ
        env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=4096' } 
    });

    currentProcess.stdout.on('data', (data) => {
        data.toString().trim().split('\n').forEach(line => { if (line.trim()) addLog(line.trim()); });
    });
    
    currentProcess.stderr.on('data', (data) => {
        data.toString().trim().split('\n').forEach(line => { if (line.trim()) addLog(`❌ ${line.trim()}`); });
    });

    currentProcess.on('close', (code) => {
        activeCmd = null; currentProcess = null;
        io.emit('status-change', { activeCmd: null });
        addLog(`🏁 Завершено (Код: ${code})`);
    });
    res.send('OK');
});

app.get('/stop', (req, res) => {
    if (currentProcess) {
        currentProcess.kill('SIGINT');
        activeCmd = null;
        io.emit('status-change', { activeCmd: null });
        addLog('🛑 ЗУПИНЕНО ВРУЧНУ');
    }
    res.send('Stopped');
});

const PORT = 3000;
server.listen(PORT, '0.0.0.0', () => { console.log(`✅ BSSC Server online`); });