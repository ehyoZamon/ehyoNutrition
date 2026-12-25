// lib/db.ts
import { CapacitorSQLite, SQLiteConnection, SQLiteDBConnection } from '@capacitor-community/sqlite';
import { Capacitor } from '@capacitor/core';
import { initWebStore } from './sqlite-web-init';

const sqlite = new SQLiteConnection(CapacitorSQLite);
let db: SQLiteDBConnection | null = null;
let initPromise: Promise<SQLiteDBConnection | null> | null = null;

/** Колонки installed_packs: нужны и схеме, и починке старых резервных копий (backup.ts). */
export const INSTALLED_PACKS_COLUMNS = [
  { column: "id", value: "TEXT PRIMARY KEY" },
  { column: "version", value: "INTEGER NOT NULL" },
  { column: "title", value: "TEXT NOT NULL" },
  { column: "url", value: "TEXT" },
  { column: "sha256", value: "TEXT" },
  { column: "product_count", value: "INTEGER NOT NULL" },
  { column: "added_ids", value: "TEXT NOT NULL DEFAULT '[]'" },
  { column: "installed_at", value: "TEXT NOT NULL" },
];
const columnsSql = (columns: { column: string; value: string }[]) =>
  columns.map((c) => `${c.column} ${c.value}`).join(", ");

// Комментарии держим здесь, а не внутри SQL. Android-плагин режет текст на команды
// по «;» в конце строки ещё до того, как уберёт комментарии: комментарий с «;»
// превращается в пустую команду, и база не открывается. Комментарий внутри
// CREATE TABLE попадает в резервную копию как «колонка», и она не восстанавливается.
//
// weight_log — история веса: одна запись в день.
// custom_foods — блюда, которые пользователь собрал сам (модуль Create Food);
//   в diary.product_id такое блюдо хранится как -custom_foods.id.
// installed_packs — реестр установленных пакетов продуктов (lib/catalog/packs.ts).
//   Сами данные пакета — в базе каталога и в файле packs/<id>.json папки приложения;
//   по реестру пакеты накатываются заново после обновления базы каталога и
//   скачиваются повторно после восстановления копии на другом устройстве.
//   title — JSON { en, ru, ... }; url — откуда скачан (NULL — импорт из файла);
//   added_ids — JSON: id продуктов, которых не было в каталоге.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS diary_dates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL UNIQUE
  );

  CREATE TABLE IF NOT EXISTS diary (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    amount REAL NOT NULL,
    date TEXT NOT NULL,
    meal TEXT NOT NULL DEFAULT 'uncategorized',
    status TEXT NOT NULL DEFAULT 'consumed',
    from_plan INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_diary_date ON diary(date);
  CREATE INDEX IF NOT EXISTS idx_diary_product_id ON diary(product_id);

  CREATE TABLE IF NOT EXISTS water_log (
    date TEXT PRIMARY KEY,
    amount_ml INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS weight_log (
    date TEXT PRIMARY KEY,
    kg REAL NOT NULL
  );

  CREATE TABLE IF NOT EXISTS custom_foods (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    calories REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS custom_food_ingredients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    food_id INTEGER NOT NULL,
    product_slug TEXT NOT NULL,
    grams REAL NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_custom_food_ingredients_food ON custom_food_ingredients(food_id);

  CREATE TABLE IF NOT EXISTS installed_packs (${columnsSql(INSTALLED_PACKS_COLUMNS)});
`;

// Для установок, где таблица diary уже существовала до появления колонки
// meal (миграция "на лету"): CREATE TABLE IF NOT EXISTS не добавит колонку
// в уже созданную таблицу, поэтому проверяем и дополняем схему вручную.
// Индекс по meal тоже создаётся здесь, а не в SCHEMA — SCHEMA выполняется
// одним batch-ом ДО этой миграции, и на старой БД (diary уже есть, но без
// колонки meal) CREATE INDEX ... ON diary(meal) там упал бы с "no such
// column: meal", поскольку CREATE TABLE IF NOT EXISTS в этом случае — no-op.
async function ensureDiaryMealColumn(database: SQLiteDBConnection) {
  const info = await database.query(`PRAGMA table_info(diary)`);
  const columns = (info.values ?? []) as { name: string }[];
  const hasMeal = columns.some((c) => c.name === "meal");

  if (!hasMeal) {
    await database.execute(
      `ALTER TABLE diary ADD COLUMN meal TEXT NOT NULL DEFAULT 'uncategorized'`
    );
  }

  // Индекс теперь точно есть (либо была изначально, либо только что
  // добавлена) — индекс безопасно (пере)создать в любом случае.
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_diary_meal ON diary(meal)`);
}

// Та же миграция "на лету", что и выше, но для колонок status/from_plan —
// нужны для планирования приёма пищи (Daily Plan): status различает
// 'consumed' (уже съедено, как раньше) и 'planned' (запланировано, ещё не
// съедено и не учитывается в подсчёте суточной нормы); from_plan=1
// отмечает запись, которая была подтверждена из плана (для бейджа "from
// your daily plan" в списке Consumed).
async function ensureDiaryPlanColumns(database: SQLiteDBConnection) {
  const info = await database.query(`PRAGMA table_info(diary)`);
  const columns = (info.values ?? []) as { name: string }[];

  if (!columns.some((c) => c.name === "status")) {
    await database.execute(
      `ALTER TABLE diary ADD COLUMN status TEXT NOT NULL DEFAULT 'consumed'`
    );
  }
  if (!columns.some((c) => c.name === "from_plan")) {
    await database.execute(
      `ALTER TABLE diary ADD COLUMN from_plan INTEGER NOT NULL DEFAULT 0`
    );
  }

  await database.execute(`CREATE INDEX IF NOT EXISTS idx_diary_status ON diary(status)`);
}

// В первых версиях таблица installed_packs создавалась с комментариями внутри —
// из-за них резервная копия не восстанавливалась. Пересоздаём её один раз.
async function ensureCleanPacksTable(database: SQLiteDBConnection) {
  const res = await database.query(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'installed_packs'`);
  const sql = String((res.values?.[0] as { sql?: string } | undefined)?.sql ?? "");
  if (!sql.includes("--")) return;
  const names = INSTALLED_PACKS_COLUMNS.map((c) => c.column).join(", ");
  // execute выполняет всё одной транзакцией: при сбое таблица останется прежней
  await database.execute(`
    DROP TABLE IF EXISTS installed_packs_copy;
    CREATE TABLE installed_packs_copy AS SELECT ${names} FROM installed_packs;
    DROP TABLE installed_packs;
    CREATE TABLE installed_packs (${columnsSql(INSTALLED_PACKS_COLUMNS)});
    INSERT INTO installed_packs (${names}) SELECT ${names} FROM installed_packs_copy;
    DROP TABLE installed_packs_copy;
  `);
}

// Открывает (или переиспользует) соединение с базой name, устойчиво
// к ситуации, когда нативное соединение уже существует после
// window.location.reload() на Android, а JS-обёртка плагина
// (свежий модуль после релоада) об этом ещё не знает.
// Используется и для app_db, и для справочной базы каталога (lib/catalog/catalogDb.ts).
export async function openNamedConnection(name: string): Promise<SQLiteDBConnection> {
  try {
    const isConn = (await sqlite.isConnection(name, false)).result;

    const conn = isConn
      ? await sqlite.retrieveConnection(name, false)
      : await sqlite.createConnection(name, false, 'no-encryption', 1, false);

    await conn.open();
    return conn;
  } catch (err) {
    console.warn('[db] Первая попытка открытия соединения не удалась, пробуем retrieveConnection:', err);

    try {
      const conn = await sqlite.retrieveConnection(name, false);
      await conn.open();
      return conn;
    } catch (fallbackErr) {
      console.warn('[db] retrieveConnection тоже не сработал, закрываем и пересоздаём:', fallbackErr);

      // closeConnection может сам кинуть ошибку, если соединения и так нет —
      // это ожидаемо, поэтому глушим её и идём дальше
      await sqlite.closeConnection(name, false).catch(() => {});

      const conn = await sqlite.createConnection(name, false, 'no-encryption', 1, false);
      await conn.open();
      return conn;
    }
  }
}

// Web (jeep-sqlite): веб-хранилище поднимается один раз на всё приложение —
// его ждут и app_db, и база каталога, которые открываются параллельно.
let platformPromise: Promise<void> | null = null;

export function ensureSqliteReady(): Promise<void> {
  if (!platformPromise) {
    platformPromise = (async () => {
      if (Capacitor.getPlatform() === 'web') {
        await initWebStore();
        await sqlite.initWebStore();
      }
    })().catch((err) => {
      platformPromise = null;
      throw err;
    });
  }
  return platformPromise;
}

async function _initDB() {
  const platform = Capacitor.getPlatform();

  await ensureSqliteReady();

  db = await openNamedConnection('app_db');
  await db.execute(SCHEMA);
  await ensureDiaryMealColumn(db);
  await ensureDiaryPlanColumns(db);
  await ensureCleanPacksTable(db).catch((e) => console.error('Не удалось обновить installed_packs:', e));

  if (platform === 'web') {
    await sqlite.saveToStore('app_db');
  }

  return db;
}

// Гарантирует, что инициализация выполнится только один раз,
// даже если initDB() вызовут из нескольких компонентов параллельно.
// Важно: initPromise — module-level переменная, значит после
// window.location.reload() JS-контекст полностью пересоздаётся,
// и следующий initDB() всегда начинает с чистого initPromise = null.
export function initDB() {
  if (!initPromise) {
    initPromise = _initDB().catch((err) => {
      // Сбрасываем initPromise, чтобы следующий вызов initDB()
      // (например, при повторной попытке из DBProvider) не был
      // заблокирован навсегда зареджекченным промисом
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export function getDB() {
  return db;
}

export async function persistWeb() {
  if (Capacitor.getPlatform() === 'web') {
    await sqlite.saveToStore('app_db');
  }
}

export function getSqlite() {
  return sqlite;
}

// Закрывает соединение и сбрасывает кэш инициализации.
// Нужна перед импортом бэкапа (importFromJson не должен работать при открытом соединении).
export async function closeDB() {
  try {
    await sqlite.closeConnection('app_db', false);
  } catch {
    // соединения могло уже не быть, это нормально
  }
  db = null;
  initPromise = null;
}