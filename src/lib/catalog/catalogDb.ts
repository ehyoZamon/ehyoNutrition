// lib/catalog/catalogDb.ts
//
// Справочная база каталога (продукты, нутриенты, карточки, витамины, нормы DRI).
// Раньше всё это было JSON-файлами в src/data и public/data, теперь — одна
// SQLite-база catalogSQLite.db, которую собирает scripts/build-catalog-db.mjs.
//
// Как база попадает на устройство:
//   public/assets/databases/catalogSQLite.db  --(next export + cap sync)-->  APK assets
//   --copyFromAssets()-->  папка баз приложения, где её открывает плагин как "catalog".
//
// Копирование происходит при первом запуске и после обновления приложения, если
// версия каталога (CATALOG_VERSION, генерируется вместе с базой) не совпадает с
// meta.version в уже скопированной базе. База только для чтения: в неё ничего
// не пишем, поэтому пользовательские данные (app_db) и бэкап она не затрагивает.

import type { SQLiteDBConnection } from "@capacitor-community/sqlite";
import { ensureSqliteReady, getSqlite, openNamedConnection } from "@/lib/db";
import { CATALOG_VERSION } from "./catalogVersion";

/** Имя базы для плагина: файл catalogSQLite.db -> "catalog". */
const CATALOG_DB = "catalog";

let conn: SQLiteDBConnection | null = null;
let initPromise: Promise<SQLiteDBConnection> | null = null;

async function readVersion(db: SQLiteDBConnection): Promise<string | null> {
  try {
    const res = await db.query(`SELECT value FROM meta WHERE key = 'version'`);
    const row = rows<{ value?: string }>(res.values)[0];
    return row?.value ?? null;
  } catch {
    // базы ещё нет (плагин создал пустую) или она битая — значит, нужно копировать
    return null;
  }
}

async function closeCatalog() {
  await getSqlite()
    .closeConnection(CATALOG_DB, false)
    .catch(() => {});
  conn = null;
}

async function _initCatalog(): Promise<SQLiteDBConnection> {
  await ensureSqliteReady();
  const sqlite = getSqlite();

  // Быстрый путь: база уже скопирована и актуальна
  if ((await sqlite.isDatabase(CATALOG_DB)).result) {
    const db = await openNamedConnection(CATALOG_DB);
    const version = await readVersion(db);
    if (version === CATALOG_VERSION) return db;
    console.info(`[catalog] версия ${version ?? "—"} устарела, нужна ${CATALOG_VERSION} — перекопирую`);
    await closeCatalog();
  }

  // Первый запуск или обновление: копируем из assets (overwrite = true).
  // copyFromAssets копирует все базы из assets/databases — там лежит только каталог.
  const started = Date.now();
  await sqlite.copyFromAssets(true);
  const db = await openNamedConnection(CATALOG_DB);
  const version = await readVersion(db);
  if (version !== CATALOG_VERSION) {
    await closeCatalog();
    throw new Error(
      `[catalog] после копирования версия ${version ?? "—"}, ожидалась ${CATALOG_VERSION}. ` +
        `Пересоберите базу: npm run build:catalog`
    );
  }
  console.info(`[catalog] база скопирована за ${Date.now() - started} мс`);
  return db;
}

/** Открывает базу каталога (один раз на всё приложение). */
export function initCatalog(): Promise<SQLiteDBConnection> {
  if (conn) return Promise.resolve(conn);
  if (!initPromise) {
    initPromise = _initCatalog()
      .then((db) => {
        conn = db;
        return db;
      })
      .catch((err) => {
        initPromise = null; // дать шанс повторить
        throw err;
      });
  }
  return initPromise;
}

// На iOS плагин кладёт в values[0] служебную строку { ios_columns: [...] } — убираем её.
function rows<T>(values: unknown[] | undefined): T[] {
  const list = (values ?? []) as Record<string, unknown>[];
  return (list.length > 0 && "ios_columns" in list[0] ? list.slice(1) : list) as T[];
}

/** SELECT к базе каталога. */
export async function catalogQuery<T>(sql: string, values: unknown[] = []): Promise<T[]> {
  const db = await initCatalog();
  const res = await db.query(sql, values as never[]);
  return rows<T>(res.values);
}

/**
 * SELECT ... WHERE col IN (<placeholders>) для большого списка значений:
 * режет список на части, чтобы не упереться в лимит параметров SQLite (999 на старых сборках).
 * В sql вместо списка пишется маркер {in}.
 */
export async function catalogQueryIn<T>(
  sql: string,
  list: readonly unknown[],
  before: unknown[] = [],
  chunkSize = 500
): Promise<T[]> {
  if (list.length === 0) return [];
  const out: T[] = [];
  for (let i = 0; i < list.length; i += chunkSize) {
    const chunk = list.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => "?").join(", ");
    out.push(...(await catalogQuery<T>(sql.replace("{in}", placeholders), [...before, ...chunk])));
  }
  return out;
}
