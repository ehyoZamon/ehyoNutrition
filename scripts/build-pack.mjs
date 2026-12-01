#!/usr/bin/env node
// scripts/build-pack.mjs
//
// Собирает пакет продуктов для CDN из исходных JSON (тот же формат, что у базы
// каталога) и обновляет индекс пакетов.
//
//   node scripts/build-pack.mjs packs/usda-extra.config.json
//
// Конфиг пакета (пути — относительно файла конфига):
//   {
//     "id": "usda-extra",                    // латиница, цифры, "-" — постоянный id пакета
//     "version": 1,                          // увеличивать при каждом изменении данных
//     "title": { "en": "USDA: extra foods", "ru": "USDA: дополнительные продукты" },
//     "description": { "en": "...", "ru": "..." },   // необязательно
//     "products": { "en": "productsUSDAPacket.json", "ru": "productsUSDAPacketRu.json" },
//     "productDetails": "productDetailsUSDAPacket.zip",        // zip или папка
//     "productInfo": { "en": "productInfoUSDAPacket.zip", "ru": "productInfoUSDAPacketRu.zip" },
//     "out": "../dist/packs",               // куда положить пакет и index.json
//     "baseUrl": "https://cdn.example.com/nutridiary/packs/"  // откуда пакеты будут скачиваться
//   }
//
// Результат в папке out:
//   <id>-v<version>.json.gz  — сам пакет (gzip; приложение распаковывает его само)
//   index.json               — список пакетов для приложения (url, размер, sha256…)
//
// productDetails сопоставляются с продуктами по имени файла (= slug),
// productInfo — по полю "id" внутри файла (имена файлов там — английские названия
// продуктов, они могут не совпадать со slug).

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";

const PACK_FORMAT = "nutridiary-pack";
const PACK_FORMAT_VERSION = 1;
const INDEX_FORMAT = "nutridiary-pack-index";
const APP_LOCALES = ["en", "ru"];

function fail(msg) {
  console.error(`\n✖ build-pack: ${msg}\n`);
  process.exit(1);
}

const parseJson = (text, where) => {
  try {
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (e) {
    fail(`некорректный JSON: ${where}: ${e.message}`);
  }
};

// ---------------------------------------------------------------------------
// Чтение zip без зависимостей (central directory + zlib.inflateRawSync)
// ---------------------------------------------------------------------------
function readZip(file) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) fail(`${file}: не zip-архив`);
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) fail(`${file}: повреждён каталог zip`);
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const flags = buf.readUInt16LE(p + 8);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString(flags & 0x800 ? "utf8" : "utf8");
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;

    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(start, start + compSize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else fail(`${file}: ${name}: неподдерживаемое сжатие (${method})`);
    entries.push({ name, text: data.toString("utf8") });
  }
  return entries;
}

/** JSON-файлы из zip или папки (рекурсивно): [{ base: имя без .json, data }]. */
function readJsonSet(src) {
  if (!fs.existsSync(src)) fail(`не найдено: ${src}`);
  const out = [];
  if (fs.statSync(src).isDirectory()) {
    const walk = (dir) => {
      for (const f of fs.readdirSync(dir).sort()) {
        const full = path.join(dir, f);
        if (fs.statSync(full).isDirectory()) walk(full);
        else if (f.endsWith(".json")) out.push({ base: f.slice(0, -5), data: parseJson(fs.readFileSync(full, "utf8"), full) });
      }
    };
    walk(src);
  } else {
    for (const e of readZip(src)) {
      const base = path.posix.basename(e.name);
      if (!base.endsWith(".json") || e.name.startsWith("__MACOSX/")) continue;
      out.push({ base: base.slice(0, -5), data: parseJson(e.text, `${src}:${e.name}`) });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
const configPath = process.argv[2];
if (!configPath) fail("укажите конфиг пакета: node scripts/build-pack.mjs <config.json>");
const cfgDir = path.dirname(path.resolve(configPath));
const cfg = parseJson(fs.readFileSync(configPath, "utf8"), configPath);
const at = (p) => path.resolve(cfgDir, p);

if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(cfg.id ?? "")) fail(`id пакета "${cfg.id}" — только a-z, 0-9 и "-"`);
if (!Number.isInteger(cfg.version) || cfg.version < 1) fail("version — целое число ≥ 1");
if (!cfg.title?.en) fail("нужен title.en");
if (!cfg.products?.en) fail("нужен products.en");

const slugFromLink = (link) => String(link ?? "").substring(String(link ?? "").lastIndexOf("/") + 1);

// 1. Продукты
const lists = Object.fromEntries(
  Object.entries(cfg.products).map(([loc, file]) => [loc, parseJson(fs.readFileSync(at(file), "utf8"), file)])
);
const products = [];
const bySlug = new Map();
const byId = new Map();
for (const [i, p] of lists.en.entries()) {
  const slug = slugFromLink(p.link);
  if (!Number.isInteger(p.id) || p.id <= 0) fail(`products.en[${i}]: id должен быть целым > 0`);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) fail(`products.en[${i}]: плохой slug "${slug}" (link ${p.link})`);
  if (byId.has(p.id)) fail(`products.en: повторяется id ${p.id}`);
  if (bySlug.has(slug)) fail(`products.en: повторяется slug ${slug}`);
  if (typeof p.name !== "string" || !p.name.trim()) fail(`products.en id=${p.id}: нет name`);
  if (typeof p.calories !== "number") fail(`products.en id=${p.id}: calories не число`);
  const item = {
    id: p.id,
    slug,
    category: p.category,
    calories: p.calories,
    image: p.image ?? "",
    names: { en: p.name },
  };
  if (p.source != null) item.source = p.source;
  if (p.nutritionPercentile != null) item.nutritionPercentile = p.nutritionPercentile;
  if (p.nutritionStars != null) item.nutritionStars = p.nutritionStars;
  products.push(item);
  byId.set(p.id, item);
  bySlug.set(slug, item);
}
for (const [loc, list] of Object.entries(lists)) {
  if (loc === "en") continue;
  for (const p of list) {
    const item = byId.get(p.id);
    if (!item) fail(`products.${loc}: id ${p.id} нет в products.en`);
    if (slugFromLink(p.link) !== item.slug) fail(`products.${loc} id=${p.id}: slug отличается от en`);
    if (p.category !== item.category || p.calories !== item.calories) {
      fail(`products.${loc} id=${p.id}: category/calories отличаются от en`);
    }
    item.names[loc] = p.name;
  }
}

// 2. Детали (по имени файла = slug)
const productDetails = {};
if (cfg.productDetails) {
  for (const { base, data } of readJsonSet(at(cfg.productDetails))) {
    if (!bySlug.has(base)) fail(`productDetails/${base}.json: нет продукта с таким slug`);
    if (!Array.isArray(data.macroNutrients) || !Array.isArray(data.microNutrients)) {
      fail(`productDetails/${base}.json: нет macroNutrients/microNutrients`);
    }
    productDetails[base] = data;
  }
}

// 3. Карточки (по полю id внутри файла)
const productInfo = {};
for (const [loc, src] of Object.entries(cfg.productInfo ?? {})) {
  const map = {};
  for (const { base, data } of readJsonSet(at(src))) {
    const item = byId.get(Number(data.id));
    if (!item) fail(`productInfo.${loc}: "${base}.json" — id ${data.id} нет среди продуктов`);
    if (map[item.slug]) fail(`productInfo.${loc}: две карточки для ${item.slug}`);
    map[item.slug] = data;
  }
  productInfo[loc] = map;
}

// 4. Пакет
const pack = {
  format: PACK_FORMAT,
  formatVersion: PACK_FORMAT_VERSION,
  id: cfg.id,
  version: cfg.version,
  title: cfg.title,
  ...(cfg.description ? { description: cfg.description } : {}),
  createdAt: new Date().toISOString(),
  products,
  productDetails,
  productInfo,
};
const json = JSON.stringify(pack);
const sha256 = crypto.createHash("sha256").update(json, "utf8").digest("hex");
const gz = zlib.gzipSync(Buffer.from(json, "utf8"), { level: 9 });

const outDir = at(cfg.out ?? "dist/packs");
fs.mkdirSync(outDir, { recursive: true });
const fileName = `${cfg.id}-v${cfg.version}.json.gz`;
fs.writeFileSync(path.join(outDir, fileName), gz);

// 5. Индекс: заменяем запись этого пакета, остальные не трогаем
const indexPath = path.join(outDir, "index.json");
let index = { format: INDEX_FORMAT, formatVersion: 1, packs: [] };
if (fs.existsSync(indexPath)) index = parseJson(fs.readFileSync(indexPath, "utf8"), indexPath);
const entry = {
  id: cfg.id,
  version: cfg.version,
  title: cfg.title,
  ...(cfg.description ? { description: cfg.description } : {}),
  url: cfg.baseUrl ? new URL(fileName, cfg.baseUrl).href : fileName,
  size: gz.length,
  sha256, // от распакованного JSON — проверяется в приложении после распаковки
  productCount: products.length,
  formatVersion: PACK_FORMAT_VERSION,
};
index.packs = [...(index.packs ?? []).filter((p) => p.id !== cfg.id), entry];
index.updatedAt = new Date().toISOString();
fs.writeFileSync(indexPath, JSON.stringify(index, null, 2) + "\n");

// 6. Отчёт
const missing = (map) => products.filter((p) => !map[p.slug]).length;
console.log(
  `✔ ${path.relative(process.cwd(), path.join(outDir, fileName))} — ${(gz.length / 1024).toFixed(0)} КБ ` +
    `(JSON ${(json.length / 1024 / 1024).toFixed(1)} МБ)\n` +
    `  products ${products.length}, details ${Object.keys(productDetails).length}, ` +
    `productInfo ${Object.entries(productInfo).map(([l, m]) => `${l}:${Object.keys(m).length}`).join(" ")}\n` +
    `  sha256 ${sha256}`
);
for (const loc of APP_LOCALES) {
  const noName = products.filter((p) => !p.names[loc]).length;
  if (noName) console.warn(`  ⚠ ${loc}: у ${noName} продуктов нет названия — в приложении будет английское`);
}
if (missing(productDetails)) console.warn(`  ⚠ у ${missing(productDetails)} продуктов нет productDetails`);
for (const [loc, map] of Object.entries(productInfo)) {
  if (missing(map)) console.warn(`  ⚠ ${loc}: у ${missing(map)} продуктов нет productInfo`);
}
