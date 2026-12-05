#!/usr/bin/env node
// scripts/build-decor.mjs
//
// Собирает пакет сезонного оформления для CDN и обновляет decor/index.json.
// Приложение (src/lib/decor.ts) проверяет обновления при запуске и при появлении
// сети, поэтому всё, что собрано и выложено здесь, доходит до пользователей без
// новой версии приложения.
//
//   node scripts/build-decor.mjs decor/new-year/new-year.config.json   — собрать/обновить пакет
//   node scripts/build-decor.mjs --remove new-year dist/decor          — убрать пакет с устройств
//
// Конфиг (пути — относительно файла конфига):
//   {
//     "id": "new-year",              // латиница, цифры, "-"
//     "version": 1,                  // увеличивать при любом изменении содержимого
//     "start": "2026-12-28",         // первый день показа (местное время устройства)
//     "end": "2027-01-10",           // последний день показа включительно
//     "minAppVersion": "1.0.0",      // необязательно: старым версиям пакет не придёт
//     "out": "../../dist/decor",     // куда положить пакет и index.json
//     "assets": { "baubles": "assets/baubles.png" },     // svg / png / webp
//     "slots": {
//       "diaryTop": { "image": "baubles", "imageDark": "…" } // картинка вверху дневника; imageDark — необязательно
//     },
//     "tokens": { "light": { "--color-…": "#…" }, "dark": { … } }   // необязательно
//   }
//
// Картинка вверху: высота на экране ~52px (+ высота статус-бара), «свисает» от
// верхнего края. Рисуйте с прозрачным фоном, верёвочки — от верхнего края файла.
// Для png достаточно ширины 300–400px.
//
// Только даты поменять — достаточно поправить start/end и пересобрать: version и
// sha256 не изменятся, приложение обновит даты без повторного скачивания.
//
// Результат в папке out (её содержимое копируется в репозиторий CDN, в папку decor/):
//   <id>-v<version>.json — пакет (картинки внутри как data:-URL)
//   index.json           — список пакетов с датами, размером и sha256
//
// Проверки здесь повторяют проверки приложения: что не пройдёт тут, приложение
// тоже отбросит. Токены должны существовать в src/app/globals.css.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const PACK_FORMAT = "nutridiary-decor";
const INDEX_FORMAT = "nutridiary-decor-index";
const FORMAT_VERSION = 1;
const MAX_PACK_CHARS = 1_500_000;
const MAX_ASSET_CHARS = 400_000;
const MAX_TOKENS = 80;

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TOKEN_NAME_RE = /^--(color|filter)-[a-z0-9-]{1,48}$/;
const HEX_RE = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_RE = /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d{1,3}|1\.0+)\s*)?\)$/;
const VAR_RE = /^var\(--color-[a-z0-9-]{1,48}\)$/;
const FILTER_FN_RE =
  /^(?:brightness|invert|saturate|sepia|hue-rotate|contrast|grayscale|opacity)\(\s*-?\d{1,4}(?:\.\d{1,3})?(?:%|deg)?\s*\)$/;
const SVG_DANGER_RE =
  /<script|<foreignobject|<iframe|<object|<embed|javascript:|\son[a-z]+\s*=|(?:href|src)\s*=\s*["']\s*(?:https?:|\/\/)/i;
const MIME = { ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp" };

function fail(msg) {
  console.error(`\n✖ build-decor: ${msg}\n`);
  process.exit(1);
}

const readJson = (file) => {
  try {
    const text = fs.readFileSync(file, "utf8");
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (e) {
    fail(`не удалось прочитать ${file}: ${e.message}`);
  }
};

function readIndex(outDir) {
  const file = path.join(outDir, "index.json");
  if (!fs.existsSync(file)) return { file, decors: [] };
  const data = readJson(file);
  if (data.format !== INDEX_FORMAT) fail(`${file}: это не индекс оформления`);
  return { file, decors: Array.isArray(data.decors) ? data.decors : [] };
}

function writeIndex(file, decors) {
  decors.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.id.localeCompare(b.id)));
  const index = { format: INDEX_FORMAT, formatVersion: FORMAT_VERSION, updatedAt: new Date().toISOString(), decors };
  fs.writeFileSync(file, JSON.stringify(index, null, 2) + "\n");
}

// ---------------------------------------------------------------------------
// --remove <id> <outDir>: убрать пакет из индекса (приложения удалят его у себя)
// ---------------------------------------------------------------------------
if (process.argv[2] === "--remove") {
  const [, , , id, outDir = "dist/decor"] = process.argv;
  if (!id) fail("укажите id пакета: --remove <id> [папка out]");
  const { file, decors } = readIndex(path.resolve(outDir));
  const left = decors.filter((d) => d.id !== id);
  if (left.length === decors.length) fail(`пакета ${id} нет в ${file}`);
  writeIndex(file, left);
  console.log(`✔ ${id} убран из ${path.relative(process.cwd(), file)} — выложите index.json на CDN`);
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Сборка пакета
// ---------------------------------------------------------------------------
const configPath = process.argv[2];
if (!configPath) fail("укажите конфиг: node scripts/build-decor.mjs decor/<id>/<id>.config.json");
const cfg = readJson(configPath);
const at = (p) => path.resolve(path.dirname(path.resolve(configPath)), p);

if (!ID_RE.test(cfg.id ?? "")) fail(`id «${cfg.id}»: только латиница, цифры и "-"`);
if (!Number.isInteger(cfg.version) || cfg.version < 1) fail("version — целое число ≥ 1");
if (!DATE_RE.test(cfg.start ?? "") || !DATE_RE.test(cfg.end ?? "")) fail("start/end — даты YYYY-MM-DD");
if (cfg.end < cfg.start) fail("end раньше start");

// Токены: имя должно существовать в globals.css, значение — только цвет/фильтр
const globalsPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../src/app/globals.css");
const knownTokens = fs.existsSync(globalsPath)
  ? new Set(fs.readFileSync(globalsPath, "utf8").match(/--(?:color|filter)-[a-z0-9-]+(?=\s*:)/g) ?? [])
  : null;
if (!knownTokens) console.warn(`⚠ не найден ${globalsPath} — имена токенов не проверены`);

function checkTokens(where, raw) {
  if (raw === undefined) return {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) fail(`${where}: ожидается объект`);
  const entries = Object.entries(raw);
  if (entries.length > MAX_TOKENS) fail(`${where}: больше ${MAX_TOKENS} переменных`);
  for (const [name, value] of entries) {
    if (!TOKEN_NAME_RE.test(name)) fail(`${where}: недопустимое имя ${name}`);
    if (knownTokens && !knownTokens.has(name)) fail(`${where}: ${name} нет в globals.css`);
    const v = String(value).trim();
    const ok = name.startsWith("--filter-")
      ? v === "none" || v.split(/\s+(?![^(]*\))/).every((p) => FILTER_FN_RE.test(p))
      : v === "transparent" || HEX_RE.test(v) || RGB_RE.test(v) || VAR_RE.test(v);
    if (typeof value !== "string" || !ok) fail(`${where}: недопустимое значение ${name}: ${value}`);
  }
  return raw;
}

const assets = {};
for (const [name, rel] of Object.entries(cfg.assets ?? {})) {
  if (!ID_RE.test(name)) fail(`assets: недопустимое имя ${name}`);
  const file = at(rel);
  const mime = MIME[path.extname(file).toLowerCase()];
  if (!mime) fail(`assets.${name}: поддерживаются .svg, .png, .webp`);
  let buf = fs.readFileSync(file);
  if (mime === "image/svg+xml") {
    let svg = buf.toString("utf8");
    if (SVG_DANGER_RE.test(svg)) fail(`assets.${name}: svg содержит скрипты, обработчики или внешние ссылки`);
    svg = svg.replace(/<!--[\s\S]*?-->/g, "").replace(/>\s+</g, "><").trim();
    buf = Buffer.from(svg, "utf8");
  }
  const url = `data:${mime};base64,${buf.toString("base64")}`;
  if (url.length > MAX_ASSET_CHARS) fail(`assets.${name}: больше ${Math.round(MAX_ASSET_CHARS / 1024)} КБ после кодирования`);
  assets[name] = url;
}
const ref = (where, name) => {
  if (name === undefined) return undefined;
  if (!(name in assets)) fail(`${where}: нет картинки «${name}» в assets`);
  return name;
};

const slots = {};
const s = cfg.slots ?? {};
for (const key of Object.keys(s)) {
  if (key !== "diaryTop") fail(`slots.${key}: неизвестное место (есть только diaryTop)`);
}
if (s.diaryTop) {
  if (!s.diaryTop.image) fail("slots.diaryTop: нужна картинка");
  slots.diaryTop = { image: ref("slots.diaryTop.image", s.diaryTop.image) };
  if (s.diaryTop.imageDark) slots.diaryTop.imageDark = ref("slots.diaryTop.imageDark", s.diaryTop.imageDark);
}
if (cfg.effect) fail("effect больше не поддерживается — уберите его из конфига");

const pack = {
  format: PACK_FORMAT,
  formatVersion: FORMAT_VERSION,
  id: cfg.id,
  version: cfg.version,
  tokens: { light: checkTokens("tokens.light", cfg.tokens?.light), dark: checkTokens("tokens.dark", cfg.tokens?.dark) },
  assets,
  slots,
};

const json = JSON.stringify(pack);
if (json.length > MAX_PACK_CHARS) fail(`пакет больше ${Math.round(MAX_PACK_CHARS / 1024)} КБ — уменьшите картинки`);
const sha256 = crypto.createHash("sha256").update(json, "utf8").digest("hex");

const outDir = at(cfg.out ?? "dist/decor");
fs.mkdirSync(outDir, { recursive: true });
const fileName = `${cfg.id}-v${cfg.version}.json`;
fs.writeFileSync(path.join(outDir, fileName), json);

const { file: indexFile, decors } = readIndex(outDir);
const previous = decors.find((d) => d.id === cfg.id);
if (previous && previous.version === cfg.version && previous.sha256 !== sha256) {
  fail(`содержимое ${cfg.id} изменилось, а version осталась ${cfg.version} — увеличьте version`);
}
const entry = {
  id: cfg.id,
  version: cfg.version,
  start: cfg.start,
  end: cfg.end,
  ...(cfg.minAppVersion ? { minAppVersion: cfg.minAppVersion } : {}),
  url: fileName,
  size: Buffer.byteLength(json),
  sha256,
};
writeIndex(indexFile, [...decors.filter((d) => d.id !== cfg.id), entry]);

const overlaps = decors.filter((d) => d.id !== cfg.id && d.start <= cfg.end && cfg.start <= d.end).map((d) => d.id);
if (overlaps.length) console.warn(`⚠ даты пересекаются с: ${overlaps.join(", ")} — показывается пакет с более поздним start`);

console.log(
  `✔ ${path.relative(process.cwd(), path.join(outDir, fileName))} — ${(entry.size / 1024).toFixed(0)} КБ, ` +
    `${cfg.start} … ${cfg.end}\n✔ ${path.relative(process.cwd(), indexFile)} обновлён — выложите папку на CDN`,
);
