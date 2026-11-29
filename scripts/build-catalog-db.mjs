#!/usr/bin/env node
// scripts/build-catalog-db.mjs
//
// Собирает справочную базу каталога (catalogSQLite.db) из JSON-файлов проекта.
//
//   node scripts/build-catalog-db.mjs           — собрать, если исходники изменились
//   node scripts/build-catalog-db.mjs --force   — собрать в любом случае
//
// Результат:
//   public/assets/databases/catalogSQLite.db   — сама база (уезжает в APK вместе с out/)
//   public/assets/databases/databases.json     — список баз для copyFromAssets (нужен web/jeep-sqlite)
//   src/lib/catalog/catalogVersion.ts          — версия каталога; приложение сравнивает её
//                                                с meta.version в скопированной базе и при
//                                                расхождении перекопирует базу из assets
//
// Пользовательские данные (дневник, вода, свои блюда) сюда НЕ попадают — они живут
// в отдельной базе app_db (lib/db.ts) и только она уходит в бэкап.
//
// Запись: sql.js (уже есть в зависимостях проекта для jeep-sqlite). Если его нет —
// встроенный node:sqlite (Node 22.5+).

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const r = (...p) => path.join(ROOT, ...p);

// ---------------------------------------------------------------------------
// Откуда брать данные. Все пути — в одном месте: если перенесёте исходники
// из public/ (чтобы JSON не ехали в APK вторым экземпляром), поправьте только здесь.
// ---------------------------------------------------------------------------
const LOCALES = ["en", "ru"];
const CONFIG = {
  products: (loc) => r("src/data", loc, "products.json"),
  // детали (нутриенты) приложение всегда берёт из en — ru-папка не используется
  productDetailsDir: r("public/data/en/productDetails"),
  productInfoDir: (loc) => r("public/data", loc, "productInfo"),
  productInfoPackedDir: (loc) => r("public/data", loc, "productInfo-packed"),
  topProducts: r("public/data/topProducts.json"),
  vitamins: (loc) => r("src/data", loc, "vitamins.json"),
  vitaminDetails: (loc) => r("src/data", loc, "vitaminDetails.json"),
  vitaminDRI: r("src/data/en/vitaminDRI.json"),

  outDir: r("public/assets/databases"),
  outFile: "catalogSQLite.db", // суффикс SQLite.db обязателен для copyFromAssets
  versionFile: r("src/lib/catalog/catalogVersion.ts"),
};

// Меняйте при изменении схемы: версия попадает в хэш, и база на устройствах перекопируется.
const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;

-- Каталог продуктов. id = id из products.json, на него ссылается app_db.diary.product_id.
CREATE TABLE products (
  id                   INTEGER PRIMARY KEY,
  slug                 TEXT    NOT NULL UNIQUE,
  sort_order           INTEGER NOT NULL,
  category             TEXT    NOT NULL,
  calories             REAL    NOT NULL,
  image                TEXT    NOT NULL,
  source               TEXT,
  nutrition_percentile REAL,
  nutrition_stars      INTEGER
);

-- Локализованные названия. name_search: нижний регистр, ё -> е (по нему можно искать в SQL).
CREATE TABLE product_names (
  product_id  INTEGER NOT NULL REFERENCES products(id),
  locale      TEXT    NOT NULL,
  name        TEXT    NOT NULL,
  name_search TEXT    NOT NULL,
  PRIMARY KEY (product_id, locale)
) WITHOUT ROWID;
CREATE INDEX idx_product_names_search ON product_names(locale, name_search);

-- Шапка карточки нутриентов (бывш. public/data/en/productDetails/<slug>.json).
CREATE TABLE product_details (
  id          INTEGER PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  category    TEXT NOT NULL,
  macro_title TEXT NOT NULL,
  micro_title TEXT NOT NULL,
  extra       TEXT            -- JSON с полями, которых нет в схеме (на будущее), иначе NULL
);

-- Справочник нутриентов: (id, slug, name) из файлов деталей встречаются тысячи раз,
-- поэтому хранятся один раз, а строки product_nutrients ссылаются на них числом.
CREATE TABLE nutrient_defs (
  id          INTEGER PRIMARY KEY,
  nutrient_id,                       -- без типа: сохраняет и строковые, и числовые id как есть
  slug        TEXT NOT NULL,
  name        TEXT NOT NULL
);
CREATE INDEX idx_nutrient_defs_slug ON nutrient_defs(slug);

-- Нутриенты продукта. section: 0 = macroNutrients, 1 = microNutrients.
-- amount — исходная строка ("2 mcg RAE"), value/unit — она же, разобранная для SQL-запросов.
CREATE TABLE product_nutrients (
  detail_id INTEGER NOT NULL REFERENCES product_details(id),
  section   INTEGER NOT NULL,
  position  INTEGER NOT NULL,
  nutrient  INTEGER NOT NULL REFERENCES nutrient_defs(id),
  amount    TEXT    NOT NULL,
  value     REAL,
  unit      TEXT,
  extra     TEXT,
  PRIMARY KEY (detail_id, section, position)
) WITHOUT ROWID;

-- Текстовая карточка продукта (бывш. productInfo / productInfo-packed). data — JSON документа.
-- Обычная rowid-таблица, а не WITHOUT ROWID: строки по несколько КБ, а в WITHOUT ROWID
-- такие строки почти целиком уходят в overflow-страницы (база вышла бы на ~30% больше).
CREATE TABLE product_info (
  id     INTEGER PRIMARY KEY,
  slug   TEXT NOT NULL,
  locale TEXT NOT NULL,
  data   TEXT NOT NULL,
  UNIQUE (slug, locale)
);

-- Топ продуктов по нутриенту (бывш. public/data/topProducts.json).
CREATE TABLE top_products (
  nutrient_slug TEXT    NOT NULL,
  position      INTEGER NOT NULL,
  product_slug  TEXT    NOT NULL,
  amount        TEXT    NOT NULL,
  PRIMARY KEY (nutrient_slug, position)
) WITHOUT ROWID;

-- Список витаминов/минералов (бывш. src/data/<locale>/vitamins.json).
CREATE TABLE vitamins (
  locale      TEXT    NOT NULL,
  slug        TEXT    NOT NULL,
  sort_order  INTEGER NOT NULL,
  id          INTEGER NOT NULL,
  name        TEXT    NOT NULL,
  category    TEXT    NOT NULL,
  grp         TEXT    NOT NULL,
  daily_value,                       -- без типа: бывает и числом, и строкой ("no official value")
  unit        TEXT    NOT NULL,
  benefit     TEXT    NOT NULL,
  image       TEXT    NOT NULL,
  organs      TEXT,                  -- JSON-массив или NULL
  PRIMARY KEY (locale, slug)
) WITHOUT ROWID;

-- Подробные статьи о витаминах (бывш. vitaminDetails.json). data — JSON VitaminDetail.
CREATE TABLE vitamin_details (
  id     INTEGER PRIMARY KEY,
  slug   TEXT NOT NULL,
  locale TEXT NOT NULL,
  data   TEXT NOT NULL,
  UNIQUE (slug, locale)
);

-- Нормы потребления (бывш. src/data/en/vitaminDRI.json, одна на все языки). data — JSON записи.
CREATE TABLE vitamin_dri (
  id   INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  data TEXT NOT NULL
);
`;

// ---------------------------------------------------------------------------
// Утилиты
// ---------------------------------------------------------------------------
const hash = crypto.createHash("sha256");
hash.update(`schema:${SCHEMA_VERSION}\n${SCHEMA}`);

/** Читает JSON и сразу добавляет содержимое файла в хэш версии. */
function readJson(file) {
  const raw = fs.readFileSync(file, "utf8");
  hash.update(`\n${path.relative(ROOT, file)}\n`);
  hash.update(raw);
  try {
    return JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch (e) {
    throw new Error(`Некорректный JSON: ${path.relative(ROOT, file)}: ${e.message}`);
  }
}

const listJson = (dir) =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()
    : [];

const slugFromLink = (link) => String(link).substring(String(link).lastIndexOf("/") + 1);
const normalize = (s) => String(s).toLowerCase().replace(/ё/g, "е");
const nn = (v) => (v === undefined ? null : v);

function pickExtra(obj, known) {
  const extra = {};
  let has = false;
  for (const k of Object.keys(obj)) {
    if (!known.has(k)) {
      extra[k] = obj[k];
      has = true;
    }
  }
  return has ? JSON.stringify(extra) : null;
}

function parseAmount(amount) {
  const m = String(amount ?? "").trim().replace(",", ".").match(/^(-?\d+(?:\.\d+)?)\s*(.*)$/);
  return m ? { value: Number(m[1]), unit: m[2].trim() || null } : { value: null, unit: null };
}

function fail(msg) {
  console.error(`\n✖ build-catalog-db: ${msg}\n`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Чтение и проверка исходников
// ---------------------------------------------------------------------------
const PRODUCT_KEYS = new Set([
  "id", "name", "category", "calories", "image", "favorite", "link",
  "nutritionPercentile", "nutritionStars", "source",
]);

function loadProducts() {
  const byLocale = Object.fromEntries(LOCALES.map((loc) => [loc, readJson(CONFIG.products(loc))]));
  const base = byLocale.en;
  const seenIds = new Set();
  const seenSlugs = new Set();

  base.forEach((p, i) => {
    for (const k of Object.keys(p)) {
      if (!PRODUCT_KEYS.has(k)) fail(`products.json[${i}]: неизвестное поле "${k}" — добавьте его в схему`);
    }
    if (!Number.isInteger(p.id)) fail(`products.json[${i}]: id не целое число`);
    if (seenIds.has(p.id)) fail(`products.json: повторяется id ${p.id}`);
    const slug = slugFromLink(p.link);
    if (seenSlugs.has(slug)) fail(`products.json: повторяется slug "${slug}"`);
    seenIds.add(p.id);
    seenSlugs.add(slug);
  });

  // Остальные локали должны отличаться только названием
  for (const loc of LOCALES.filter((l) => l !== "en")) {
    const byId = new Map(byLocale[loc].map((p) => [p.id, p]));
    if (byId.size !== base.length) fail(`${loc}/products.json: ${byId.size} продуктов, а в en — ${base.length}`);
    for (const p of base) {
      const q = byId.get(p.id);
      if (!q) fail(`${loc}/products.json: нет продукта id=${p.id}`);
      for (const k of PRODUCT_KEYS) {
        if (k === "name") continue;
        if (JSON.stringify(p[k]) === JSON.stringify(q[k])) continue;
        // поле есть только в одной локали — берём заполненное значение
        if (p[k] === undefined || q[k] === undefined) {
          console.warn(`  ⚠ id=${p.id}: поле "${k}" есть только в одной локали (${p[k] ?? q[k]}) — беру его`);
          p[k] ??= q[k];
          continue;
        }
        fail(`${loc}/products.json id=${p.id}: поле "${k}" отличается от en — схема хранит его один раз`);
      }
    }
  }
  return byLocale;
}

const DETAIL_KEYS = new Set(["slug", "name", "category", "macroTitle", "macroNutrients", "microTitle", "microNutrients"]);
const NUTRIENT_KEYS = new Set(["id", "name", "slug", "amount"]);

// ---------------------------------------------------------------------------
// Запись: sql.js или node:sqlite
// ---------------------------------------------------------------------------
async function openWriter(outPath) {
  try {
    const { default: initSqlJs } = await import("sql.js");
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    return {
      engine: "sql.js",
      exec: (sql) => db.exec(sql),
      prepare(sql) {
        const st = db.prepare(sql);
        return { run: (...params) => st.run(params.map(nn)), free: () => st.free() };
      },
      finish() {
        fs.writeFileSync(outPath, Buffer.from(db.export()));
        db.close();
      },
    };
  } catch (e) {
    if (e?.code !== "ERR_MODULE_NOT_FOUND") throw e;
  }

  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    fail("нет ни sql.js (npm i), ни node:sqlite (нужен Node 22.5+)");
  }
  const tmp = `${outPath}.tmp`;
  fs.rmSync(tmp, { force: true });
  const db = new DatabaseSync(tmp);
  return {
    engine: "node:sqlite",
    exec: (sql) => db.exec(sql),
    prepare(sql) {
      const st = db.prepare(sql);
      return { run: (...params) => st.run(...params.map(nn)), free: () => {} };
    },
    finish() {
      db.close();
      fs.renameSync(tmp, outPath);
    },
  };
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
async function main() {
  const force = process.argv.includes("--force");
  const started = Date.now();

  // 1. Читаем всё (заодно считаем хэш версии)
  const products = loadProducts();

  const detailFiles = listJson(CONFIG.productDetailsDir);
  const details = detailFiles.map((f) => ({
    slug: f.slice(0, -5),
    data: readJson(path.join(CONFIG.productDetailsDir, f)),
  }));

  const productInfo = {};
  for (const loc of LOCALES) {
    const dir = CONFIG.productInfoDir(loc);
    const files = listJson(dir);
    const map = new Map();
    if (files.length > 0) {
      for (const f of files) map.set(f.slice(0, -5), readJson(path.join(dir, f)));
    } else {
      // нет исходной папки — берём уже упакованные шарды
      const packedDir = CONFIG.productInfoPackedDir(loc);
      for (const f of listJson(packedDir)) {
        for (const [slug, doc] of Object.entries(readJson(path.join(packedDir, f)))) map.set(slug, doc);
      }
    }
    productInfo[loc] = map;
  }

  const topProducts = fs.existsSync(CONFIG.topProducts) ? readJson(CONFIG.topProducts) : {};
  const vitamins = Object.fromEntries(LOCALES.map((loc) => [loc, readJson(CONFIG.vitamins(loc))]));
  const vitaminDetails = Object.fromEntries(LOCALES.map((loc) => [loc, readJson(CONFIG.vitaminDetails(loc))]));
  const vitaminDRI = readJson(CONFIG.vitaminDRI);

  const version = hash.digest("hex").slice(0, 16);
  const outPath = path.join(CONFIG.outDir, CONFIG.outFile);

  // 2. Ничего не поменялось — выходим (быстрый путь для predev/prebuild)
  if (!force && fs.existsSync(outPath) && fs.existsSync(CONFIG.versionFile)) {
    const current = fs.readFileSync(CONFIG.versionFile, "utf8").match(/CATALOG_VERSION = "([^"]+)"/)?.[1];
    if (current === version) {
      console.log(`✔ catalog db актуальна (version ${version}), пропускаю сборку`);
      return;
    }
  }

  // 3. Пишем базу
  fs.mkdirSync(CONFIG.outDir, { recursive: true });
  const w = await openWriter(outPath);
  w.exec("PRAGMA page_size = 4096;");
  w.exec(SCHEMA);
  w.exec("BEGIN;");

  const productSlugs = new Set();
  {
    const insP = w.prepare(
      `INSERT INTO products (id, slug, sort_order, category, calories, image, source, nutrition_percentile, nutrition_stars)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insN = w.prepare(`INSERT INTO product_names (product_id, locale, name, name_search) VALUES (?, ?, ?, ?)`);
    products.en.forEach((p, i) => {
      const slug = slugFromLink(p.link);
      productSlugs.add(slug);
      insP.run(p.id, slug, i, p.category, p.calories, p.image ?? "", p.source, p.nutritionPercentile, p.nutritionStars);
    });
    for (const loc of LOCALES) {
      for (const p of products[loc]) insN.run(p.id, loc, p.name, normalize(p.name));
    }
    insP.free();
    insN.free();
  }

  let nutrientRows = 0;
  {
    const insD = w.prepare(
      `INSERT INTO product_details (id, slug, name, category, macro_title, micro_title, extra) VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const insDef = w.prepare(`INSERT INTO nutrient_defs (id, nutrient_id, slug, name) VALUES (?, ?, ?, ?)`);
    const insN = w.prepare(
      `INSERT INTO product_nutrients (detail_id, section, position, nutrient, amount, value, unit, extra)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const defs = new Map(); // JSON([id, slug, name]) -> nutrient_defs.id
    const defId = (n) => {
      const key = JSON.stringify([n.id ?? null, n.slug ?? "", n.name ?? ""]);
      let id = defs.get(key);
      if (id === undefined) {
        id = defs.size + 1;
        defs.set(key, id);
        insDef.run(id, n.id, n.slug ?? "", n.name ?? "");
      }
      return id;
    };

    details.forEach(({ slug, data: d }, i) => {
      const detailId = i + 1;
      let extra = pickExtra(d, DETAIL_KEYS);
      // slug внутри файла обычно совпадает с именем файла; если нет — сохраняем исходный
      if (d.slug !== undefined && d.slug !== slug) {
        extra = JSON.stringify({ ...(extra ? JSON.parse(extra) : {}), slug: d.slug });
      }
      insD.run(detailId, slug, d.name ?? "", d.category ?? "", d.macroTitle ?? "", d.microTitle ?? "", extra);
      [d.macroNutrients ?? [], d.microNutrients ?? []].forEach((list, section) => {
        list.forEach((n, pos) => {
          const { value, unit } = parseAmount(n.amount);
          insN.run(detailId, section, pos, defId(n), n.amount ?? "", value, unit, pickExtra(n, NUTRIENT_KEYS));
          nutrientRows++;
        });
      });
    });
    insD.free();
    insDef.free();
    insN.free();
  }

  {
    const ins = w.prepare(`INSERT INTO product_info (slug, locale, data) VALUES (?, ?, ?)`);
    for (const loc of LOCALES) {
      for (const [slug, doc] of productInfo[loc]) ins.run(slug, loc, JSON.stringify(doc));
    }
    ins.free();
  }

  {
    const ins = w.prepare(`INSERT INTO top_products (nutrient_slug, position, product_slug, amount) VALUES (?, ?, ?, ?)`);
    for (const [nutrient, list] of Object.entries(topProducts)) {
      list.forEach((e, pos) => ins.run(nutrient, pos, e.slug, e.amount ?? ""));
    }
    ins.free();
  }

  {
    const ins = w.prepare(
      `INSERT INTO vitamins (locale, slug, sort_order, id, name, category, grp, daily_value, unit, benefit, image, organs)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const loc of LOCALES) {
      vitamins[loc].forEach((v, i) => {
        ins.run(
          loc, slugFromLink(v.link), i, v.id, v.name, v.category, v.group, v.dailyValue, v.unit ?? "",
          v.benefit ?? "", v.image ?? "", v.organs ? JSON.stringify(v.organs) : null
        );
      });
    }
    ins.free();
  }

  {
    const insD = w.prepare(`INSERT INTO vitamin_details (slug, locale, data) VALUES (?, ?, ?)`);
    for (const loc of LOCALES) {
      for (const [slug, doc] of Object.entries(vitaminDetails[loc])) insD.run(slug, loc, JSON.stringify(doc));
    }
    insD.free();
    const insR = w.prepare(`INSERT INTO vitamin_dri (slug, data) VALUES (?, ?)`);
    for (const [slug, doc] of Object.entries(vitaminDRI)) insR.run(slug, JSON.stringify(doc));
    insR.free();
  }

  const insM = w.prepare(`INSERT INTO meta (key, value) VALUES (?, ?)`);
  insM.run("version", version);
  insM.run("schema_version", String(SCHEMA_VERSION));
  insM.run("built_at", new Date().toISOString());
  insM.free();

  w.exec("COMMIT;");
  w.exec("ANALYZE;");
  w.exec("VACUUM;");
  w.finish();

  // 4. databases.json (для web/jeep-sqlite copyFromAssets) — дописываем, не затирая чужие базы
  const listPath = path.join(CONFIG.outDir, "databases.json");
  let list = { databaseList: [] };
  if (fs.existsSync(listPath)) {
    try {
      list = JSON.parse(fs.readFileSync(listPath, "utf8"));
    } catch {
      /* битый файл — перезапишем */
    }
  }
  list.databaseList = Array.from(new Set([...(list.databaseList ?? []), CONFIG.outFile]));
  fs.writeFileSync(listPath, JSON.stringify(list, null, 2) + "\n");

  // 5. Версия для приложения
  fs.mkdirSync(path.dirname(CONFIG.versionFile), { recursive: true });
  fs.writeFileSync(
    CONFIG.versionFile,
    `// Сгенерировано scripts/build-catalog-db.mjs — не редактировать вручную.\n` +
      `// Должно совпадать с meta.version в public/assets/databases/${CONFIG.outFile}.\n` +
      `export const CATALOG_VERSION = "${version}";\n`
  );

  // 6. Отчёт и предупреждения о дырах в данных
  const detailSlugs = new Set(details.map((d) => d.slug));
  const missingDetails = [...productSlugs].filter((s) => !detailSlugs.has(s)).length;
  const sizeMb = (fs.statSync(outPath).size / 1024 / 1024).toFixed(1);
  console.log(
    `✔ ${path.relative(ROOT, outPath)} (${sizeMb} MB, ${w.engine}, ${((Date.now() - started) / 1000).toFixed(1)} s)\n` +
      `  version ${version}\n` +
      `  products ${products.en.length}, details ${details.length}, nutrients ${nutrientRows}, ` +
      `productInfo ${LOCALES.map((l) => `${l}:${productInfo[l].size}`).join(" ")}, ` +
      `vitamins ${vitamins.en.length}, topProducts ${Object.keys(topProducts).length}`
  );
  if (missingDetails > 0) console.warn(`  ⚠ у ${missingDetails} продуктов нет productDetails`);
  for (const loc of LOCALES) {
    const miss = [...productSlugs].filter((s) => !productInfo[loc].has(s)).length;
    if (miss > 0) console.warn(`  ⚠ ${loc}: у ${miss} продуктов нет productInfo`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
