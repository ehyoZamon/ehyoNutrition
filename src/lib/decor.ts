// lib/decor.ts
//
// Сезонное и праздничное оформление, которое обновляется с CDN без новой версии
// приложения.
//
// Как устроено:
//   • На CDN рядом с пакетами продуктов лежит decor/index.json — список пакетов
//     оформления с датами показа, и сами пакеты <id>-v<version>.json. Их собирает
//     scripts/build-decor.mjs. Адрес индекса — NEXT_PUBLIC_DECOR_INDEX_URL, а если
//     он не задан — «../decor/index.json» относительно NEXT_PUBLIC_PACKS_INDEX_URL.
//   • Пакет — только данные: картинка вверху страницы дневника (svg/png/webp как
//     data:-URL, можно отдельную для тёмной темы) и, по желанию, значения
//     CSS-переменных (--color-*, --filter-*). Кода в пакете нет и быть не может:
//     всё, что не прошло строгую проверку ниже, отбрасывается целиком.
//   • Картинки показываются только через <img>: скрипты внутри svg там не выполняются.
//   • Проверка обновлений — при запуске и при появлении сети, не чаще раза в
//     CHECK_INTERVAL_MS. Подходящий по датам пакет скачивается заранее (за
//     PREFETCH_DAYS дней), поэтому декор включается вовремя и без интернета.
//   • Управление с сервера: изменили пакет (новая версия/sha256 в индексе) —
//     пользователи скачают его заново; поменяли даты в индексе — применятся без
//     скачивания; убрали пакет из индекса — он удалится с устройств.
//   • Применение до первой отрисовки: готовый CSS лежит в localStorage
//     (decor_css + decor_window), его вставляет скрипт в app/layout.tsx.

import { useSyncExternalStore } from "react";

// ---------------------------------------------------------------------------
// Настройки
// ---------------------------------------------------------------------------
const INDEX_FORMAT = "nutridiary-decor-index";
const PACK_FORMAT = "nutridiary-decor";
const FORMAT_VERSION = 1;

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 часов
const FETCH_TIMEOUT_MS = 15_000;
const PREFETCH_DAYS = 7;
const MAX_PACK_CHARS = 1_500_000; // весь пакет с картинками
const MAX_ASSET_CHARS = 400_000; // одна картинка (data:-URL)
const MAX_TOKENS = 80;

const KEY_ENABLED = "decor_enabled"; // "0" — пользователь выключил
const KEY_PACK = "decor_pack"; // проверенный пакет (JSON)
const KEY_CSS = "decor_css"; // готовый CSS токенов (для скрипта в layout)
const KEY_WINDOW = "decor_window"; // "YYYY-MM-DD|YYYY-MM-DD"
const KEY_CHECKED = "decor_checked_at";
const STYLE_ID = "decor-tokens";
const CHANGE_EVENT = "decor-change";

function defaultIndexUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_DECOR_INDEX_URL;
  if (explicit) return explicit;
  const packs = process.env.NEXT_PUBLIC_PACKS_INDEX_URL;
  if (!packs) return "";
  try {
    return new URL("../decor/index.json", packs).href;
  } catch {
    return "";
  }
}

/** Адрес decor/index.json. Пусто — оформление с CDN выключено. */
export const DECOR_INDEX_URL = defaultIndexUrl();
const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? "";

// ---------------------------------------------------------------------------
// Типы
// ---------------------------------------------------------------------------

/** Проверенный пакет, как он хранится на устройстве. Картинки — уже data:-URL. */
export type DecorPack = {
  id: string;
  version: number;
  sha256: string | null;
  start: string;
  end: string;
  tokens: { light: Record<string, string>; dark: Record<string, string> };
  /** Картинка вверху по центру страницы дневника. */
  diaryTop?: { image: string; imageDark?: string };
};

type IndexEntry = {
  id: string;
  version: number;
  start: string;
  end: string;
  minAppVersion?: string;
  url: string;
  size?: number;
  sha256?: string;
};

// ---------------------------------------------------------------------------
// Мелочи
// ---------------------------------------------------------------------------
const storage = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): boolean {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch {
      return false; // нет места / localStorage недоступен
    }
  },
  remove(key: string) {
    try {
      localStorage.removeItem(key);
    } catch {
      // ignore
    }
  },
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Сегодняшняя дата по местному времени: "YYYY-MM-DD" (так же считает скрипт в layout). */
export function todayKey(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function addDays(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  return todayKey(new Date(y, m - 1, d + days));
}

function versionAtLeast(current: string, required: string | undefined): boolean {
  if (!required || !current) return true;
  const a = current.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const b = required.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}

async function sha256Hex(text: string): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function fetchText(url: string): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { cache: "no-store", signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const declared = Number(res.headers.get("content-length"));
    if (declared > MAX_PACK_CHARS) throw new Error("слишком большой файл");
    const text = await res.text();
    if (text.length > MAX_PACK_CHARS) throw new Error("слишком большой файл");
    return text;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Проверка содержимого (всё, что не проходит, — отбрасывается)
// ---------------------------------------------------------------------------
const TOKEN_NAME_RE = /^--(color|filter)-[a-z0-9-]{1,48}$/;
const HEX_RE = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_RE =
  /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d{1,3}|1\.0+)\s*)?\)$/;
const VAR_RE = /^var\(--color-[a-z0-9-]{1,48}\)$/;
const FILTER_FN_RE =
  /^(?:brightness|invert|saturate|sepia|hue-rotate|contrast|grayscale|opacity)\(\s*-?\d{1,4}(?:\.\d{1,3})?(?:%|deg)?\s*\)$/;

/** Токен должен уже существовать в app/globals.css — пакет не может заводить новые. */
function isKnownToken(name: string): boolean {
  if (typeof document === "undefined") return false;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() !== "";
}

function isValidTokenValue(name: string, value: string): boolean {
  const v = value.trim();
  if (name.startsWith("--filter-")) {
    if (v === "none") return true;
    const parts = v.split(/\s+(?![^(]*\))/);
    return parts.length > 0 && parts.length <= 10 && parts.every((p) => FILTER_FN_RE.test(p));
  }
  return v === "transparent" || HEX_RE.test(v) || RGB_RE.test(v) || VAR_RE.test(v);
}

function checkTokens(raw: unknown): Record<string, string> {
  if (raw === undefined) return {};
  if (!isObj(raw)) throw new Error("tokens: ожидается объект");
  const entries = Object.entries(raw);
  if (entries.length > MAX_TOKENS) throw new Error("tokens: слишком много переменных");
  const out: Record<string, string> = {};
  for (const [name, value] of entries) {
    if (!TOKEN_NAME_RE.test(name) || typeof value !== "string" || !isValidTokenValue(name, value)) {
      throw new Error(`tokens: недопустимая переменная ${name}`);
    }
    if (!isKnownToken(name)) throw new Error(`tokens: неизвестная переменная ${name}`);
    out[name] = value.trim();
  }
  return out;
}

const SVG_DANGER_RE =
  /<script|<foreignobject|<iframe|<object|<embed|javascript:|\son[a-z]+\s*=|(?:href|src)\s*=\s*["']\s*(?:https?:|\/\/)/i;

function checkAsset(name: string, raw: unknown): string {
  if (typeof raw !== "string" || raw.length > MAX_ASSET_CHARS) throw new Error(`assets.${name}: недопустимый размер`);
  const m = /^data:image\/(svg\+xml|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(raw);
  if (!m) throw new Error(`assets.${name}: ожидается data:image/(svg+xml|png|webp);base64`);
  if (m[1] === "svg+xml") {
    let svg: string;
    try {
      svg = atob(m[2]);
    } catch {
      throw new Error(`assets.${name}: повреждён base64`);
    }
    if (!/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(svg) || SVG_DANGER_RE.test(svg)) {
      throw new Error(`assets.${name}: svg содержит недопустимые элементы`);
    }
  }
  return raw;
}

/** Разбирает и проверяет пакет. Бросает Error, если хоть что-то не так. */
function parseDecorPack(json: string, entry: IndexEntry, sha256: string | null): DecorPack {
  const data: unknown = JSON.parse(json);
  if (!isObj(data) || data.format !== PACK_FORMAT) throw new Error("не пакет оформления");
  if (data.formatVersion !== FORMAT_VERSION) throw new Error("неподдерживаемая версия формата");
  if (data.id !== entry.id || data.version !== entry.version) throw new Error("id/version не совпадают с индексом");

  const assetsRaw = data.assets === undefined ? {} : data.assets;
  if (!isObj(assetsRaw)) throw new Error("assets: ожидается объект");
  const assets: Record<string, string> = {};
  for (const [name, value] of Object.entries(assetsRaw)) {
    if (!ID_RE.test(name)) throw new Error(`assets: недопустимое имя ${name}`);
    assets[name] = checkAsset(name, value);
  }
  const asset = (where: string, ref: unknown): string | undefined => {
    if (ref === undefined) return undefined;
    if (typeof ref !== "string" || !(ref in assets)) throw new Error(`${where}: нет картинки ${String(ref)}`);
    return assets[ref];
  };

  const tokensRaw = data.tokens === undefined ? {} : data.tokens;
  if (!isObj(tokensRaw)) throw new Error("tokens: ожидается { light, dark }");

  const slots = data.slots === undefined ? {} : data.slots;
  if (!isObj(slots)) throw new Error("slots: ожидается объект");

  const pack: DecorPack = {
    id: entry.id,
    version: entry.version,
    sha256,
    start: entry.start,
    end: entry.end,
    tokens: { light: checkTokens(tokensRaw.light), dark: checkTokens(tokensRaw.dark) },
  };

  for (const key of Object.keys(slots)) {
    if (key !== "diaryTop") throw new Error(`slots.${key}: неизвестное место`);
  }
  if (slots.diaryTop !== undefined) {
    const s = slots.diaryTop;
    const image = isObj(s) ? asset("slots.diaryTop.image", s.image) : undefined;
    if (!image) throw new Error("slots.diaryTop: нужна картинка");
    pack.diaryTop = { image, imageDark: isObj(s) ? asset("slots.diaryTop.imageDark", s.imageDark) : undefined };
  }
  return pack;
}

function parseIndex(text: string, indexUrl: string): IndexEntry[] {
  const data: unknown = JSON.parse(text);
  if (!isObj(data) || data.format !== INDEX_FORMAT || data.formatVersion !== FORMAT_VERSION || !Array.isArray(data.decors)) {
    throw new Error("неверный формат decor/index.json");
  }
  const out: IndexEntry[] = [];
  for (const e of data.decors) {
    if (
      !isObj(e) ||
      typeof e.id !== "string" ||
      !ID_RE.test(e.id) ||
      typeof e.version !== "number" ||
      typeof e.start !== "string" ||
      !DATE_RE.test(e.start) ||
      typeof e.end !== "string" ||
      !DATE_RE.test(e.end) ||
      e.end < e.start ||
      typeof e.url !== "string"
    ) {
      continue; // битую запись пропускаем, остальные работают
    }
    const url = new URL(e.url, indexUrl);
    if (url.protocol !== "https:" && url.hostname !== "localhost") continue;
    out.push({
      id: e.id,
      version: e.version,
      start: e.start,
      end: e.end,
      minAppVersion: typeof e.minAppVersion === "string" ? e.minAppVersion : undefined,
      url: url.href,
      size: typeof e.size === "number" ? e.size : undefined,
      sha256: typeof e.sha256 === "string" ? e.sha256.toLowerCase() : undefined,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Хранение и применение
// ---------------------------------------------------------------------------
function readStoredPack(): DecorPack | null {
  const raw = storage.get(KEY_PACK);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as DecorPack;
    return p && typeof p.id === "string" && DATE_RE.test(p.start) && DATE_RE.test(p.end) ? p : null;
  } catch {
    return null;
  }
}

/** CSS из уже проверенных токенов. Селекторы сильнее, чем :root и html.dark
 *  в globals.css, поэтому порядок подключения стилей не важен. */
function buildCss(pack: DecorPack): string {
  const block = (sel: string, tokens: Record<string, string>) => {
    const body = Object.entries(tokens)
      .map(([k, v]) => `${k}:${v};`)
      .join("");
    return body ? `${sel}{${body}}` : "";
  };
  return block("html:not(.dark)", pack.tokens.light) + block("html.dark:root", pack.tokens.dark);
}

function storePack(pack: DecorPack): boolean {
  const ok = storage.set(KEY_PACK, JSON.stringify(pack));
  if (!ok) return false;
  storage.set(KEY_CSS, buildCss(pack));
  storage.set(KEY_WINDOW, `${pack.start}|${pack.end}`);
  return true;
}

function clearStoredPack() {
  storage.remove(KEY_PACK);
  storage.remove(KEY_CSS);
  storage.remove(KEY_WINDOW);
}

export function isDecorEnabled(): boolean {
  return storage.get(KEY_ENABLED) !== "0";
}

export function setDecorEnabled(enabled: boolean) {
  if (enabled) storage.remove(KEY_ENABLED);
  else storage.set(KEY_ENABLED, "0");
  refresh();
}

const isActiveToday = (p: DecorPack, today = todayKey()) => p.start <= today && today <= p.end;

function applyStyle(pack: DecorPack | null) {
  if (typeof document === "undefined") return;
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!pack) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement("style");
    el.id = STYLE_ID;
    document.head.appendChild(el);
  }
  el.textContent = buildCss(pack);
}

// ---------------------------------------------------------------------------
// Состояние для React
// ---------------------------------------------------------------------------
let snapshot: DecorPack | null = null;
const listeners = new Set<() => void>();

function refresh() {
  const pack = readStoredPack();
  const active = pack && isDecorEnabled() && isActiveToday(pack) ? pack : null;
  applyStyle(active);
  const changed =
    (snapshot?.id ?? null) !== (active?.id ?? null) ||
    (snapshot?.version ?? null) !== (active?.version ?? null) ||
    (snapshot?.start ?? null) !== (active?.start ?? null) ||
    (snapshot?.end ?? null) !== (active?.end ?? null);
  if (changed) {
    snapshot = active;
    listeners.forEach((l) => l());
    if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGE_EVENT));
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Активное оформление (или null). Обновляется само, когда пакет меняется. */
export function useDecor(): DecorPack | null {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => null,
  );
}

// ---------------------------------------------------------------------------
// Обновление с CDN
// ---------------------------------------------------------------------------
let checking: Promise<void> | null = null;

function pickEntry(entries: IndexEntry[], today: string): IndexEntry | null {
  const compatible = entries.filter((e) => versionAtLeast(APP_VERSION, e.minAppVersion) && e.end >= today);
  const active = compatible.filter((e) => e.start <= today).sort((a, b) => (a.start < b.start ? 1 : -1));
  if (active[0]) return active[0]; // самый «свежий» из действующих
  const horizon = addDays(today, PREFETCH_DAYS);
  const upcoming = compatible.filter((e) => e.start <= horizon).sort((a, b) => (a.start < b.start ? -1 : 1));
  return upcoming[0] ?? null;
}

async function runCheck(): Promise<void> {
  const indexText = await fetchText(DECOR_INDEX_URL);
  const entries = parseIndex(indexText, DECOR_INDEX_URL);
  const today = todayKey();
  const stored = readStoredPack();
  const chosen = pickEntry(entries, today);

  if (!chosen) {
    // Пакет убрали из индекса или он закончился — удаляем с устройства
    if (stored && (stored.end < today || !entries.some((e) => e.id === stored.id))) clearStoredPack();
  } else if (
    stored &&
    stored.id === chosen.id &&
    stored.version === chosen.version &&
    (!chosen.sha256 || stored.sha256 === chosen.sha256)
  ) {
    // Тот же пакет; даты могли поменять в индексе — обновляем без скачивания
    if (stored.start !== chosen.start || stored.end !== chosen.end) {
      storePack({ ...stored, start: chosen.start, end: chosen.end });
    }
  } else {
    if (chosen.size && chosen.size > MAX_PACK_CHARS) throw new Error("пакет слишком большой");
    const json = await fetchText(chosen.url);
    const hash = await sha256Hex(json);
    if (chosen.sha256 && hash && hash !== chosen.sha256) throw new Error("не совпала контрольная сумма");
    const pack = parseDecorPack(json, chosen, hash ?? chosen.sha256 ?? null);
    if (!storePack(pack)) throw new Error("не хватило места для сохранения");
  }
  storage.set(KEY_CHECKED, String(Date.now()));
  refresh();
}

/** Проверить обновления оформления. Без force — не чаще раза в CHECK_INTERVAL_MS. */
export function checkDecorUpdates(force = false): Promise<void> {
  if (!DECOR_INDEX_URL || typeof window === "undefined") return Promise.resolve();
  if (typeof navigator !== "undefined" && navigator.onLine === false) return Promise.resolve();
  const last = Number(storage.get(KEY_CHECKED)) || 0;
  if (!force && Date.now() - last < CHECK_INTERVAL_MS) return Promise.resolve();
  if (!checking) {
    checking = runCheck()
      .catch((e) => console.warn("[decor] обновление оформления не удалось:", e instanceof Error ? e.message : e))
      .finally(() => {
        checking = null;
      });
  }
  return checking;
}

/** Запуск: применить сохранённое, проверить обновления, следить за сетью и сменой дня. */
export function initDecor(): () => void {
  refresh();
  void checkDecorUpdates();
  const onOnline = () => void checkDecorUpdates();
  const onVisible = () => {
    if (document.visibilityState !== "visible") return;
    refresh(); // наступил новый день — декор мог начаться или закончиться
    void checkDecorUpdates();
  };
  window.addEventListener("online", onOnline);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    window.removeEventListener("online", onOnline);
    document.removeEventListener("visibilitychange", onVisible);
  };
}

/** Скрипт для <head>: применяет сохранённые токены до первой отрисовки.
 *  Вставляет только CSS, который приложение само собрало из проверенных значений. */
export const DECOR_BOOT_SCRIPT =
  "try{if(localStorage.getItem('decor_enabled')!=='0'){" +
  "var w=(localStorage.getItem('decor_window')||'').split('|'),d=new Date()," +
  "t=d.getFullYear()+'-'+('0'+(d.getMonth()+1)).slice(-2)+'-'+('0'+d.getDate()).slice(-2);" +
  "var c=localStorage.getItem('decor_css');" +
  "if(c&&w[0]&&w[0]<=t&&t<=w[1]){var s=document.createElement('style');s.id='decor-tokens';" +
  "s.textContent=c;document.head.appendChild(s)}}}catch(e){}";
