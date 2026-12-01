// lib/catalog/packFormat.ts
//
// Формат пакета продуктов (его собирает scripts/build-pack.mjs) и проверка
// пакета перед импортом. Никаких обращений к базе — только структура данных.

import type { ProductDetail } from "@/lib/productDetail";
import type { ProductInfoData } from "@/components/product-info/productInfoModule";

export const PACK_FORMAT = "nutridiary-pack";
export const PACK_FORMAT_VERSION = 1;
export const PACK_INDEX_FORMAT = "nutridiary-pack-index";

/** Языки интерфейса: у каждого продукта в базе должно быть название на каждом из них. */
export const APP_LOCALES = ["en", "ru"] as const;

export type LocalizedText = Partial<Record<string, string>> & { en: string };

export type PackProduct = {
  id: number;
  slug: string;
  category: string;
  calories: number;
  image: string;
  source?: string;
  nutritionPercentile?: number;
  nutritionStars?: number;
  names: LocalizedText;
};

export type ProductPack = {
  format: typeof PACK_FORMAT;
  formatVersion: number;
  id: string;
  version: number;
  title: LocalizedText;
  description?: LocalizedText;
  createdAt?: string;
  products: PackProduct[];
  /** slug -> детали (тот же формат, что productDetails/<slug>.json) */
  productDetails: Record<string, ProductDetail>;
  /** locale -> slug -> карточка (тот же формат, что productInfo/<slug>.json) */
  productInfo: Record<string, Record<string, ProductInfoData>>;
};

/** Запись в index.json на CDN. */
export type PackIndexEntry = {
  id: string;
  version: number;
  title: LocalizedText;
  description?: LocalizedText;
  url: string;
  size: number;
  sha256: string;
  productCount: number;
  formatVersion: number;
};

export type PackIndex = {
  format: typeof PACK_INDEX_FORMAT;
  formatVersion: number;
  packs: PackIndexEntry[];
};

export class PackError extends Error {
  constructor(
    public code:
      | "invalid-json"
      | "invalid-format"
      | "too-new"
      | "checksum"
      | "conflict"
      | "network"
      | "storage",
    message: string
  ) {
    super(message);
    this.name = "PackError";
  }
}

export const localized = (text: LocalizedText | undefined, locale: string): string =>
  (text && (text[locale] ?? text.en)) ?? "";

const PACK_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Разбирает и проверяет пакет. Бросает PackError с понятным сообщением. */
export function parsePack(json: string): ProductPack {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new PackError("invalid-json", "Файл пакета повреждён (некорректный JSON)");
  }
  validatePack(data);
  return data;
}

export function validatePack(data: unknown): asserts data is ProductPack {
  const bad = (msg: string): never => {
    throw new PackError("invalid-format", `Некорректный пакет: ${msg}`);
  };
  if (!isObj(data) || data.format !== PACK_FORMAT) bad("это не пакет NutriDiary");
  const p = data as Record<string, unknown>;
  if (typeof p.formatVersion !== "number") bad("нет formatVersion");
  if ((p.formatVersion as number) > PACK_FORMAT_VERSION) {
    throw new PackError("too-new", "Пакет сделан для более новой версии приложения — обновите приложение");
  }
  if (typeof p.id !== "string" || !PACK_ID_RE.test(p.id)) bad("плохой id пакета");
  if (!Number.isInteger(p.version) || (p.version as number) < 1) bad("плохая версия пакета");
  if (!isObj(p.title) || typeof p.title.en !== "string") bad("нет title.en");
  if (!Array.isArray(p.products) || p.products.length === 0) bad("нет продуктов");
  if (!isObj(p.productDetails)) bad("нет productDetails");
  if (!isObj(p.productInfo)) bad("нет productInfo");

  const ids = new Set<number>();
  const slugs = new Set<string>();
  for (const [i, raw] of (p.products as unknown[]).entries()) {
    if (!isObj(raw)) bad(`products[${i}] не объект`);
    const pr = raw as Record<string, unknown>;
    const where = `products[${i}]`;
    if (!Number.isInteger(pr.id) || (pr.id as number) <= 0) bad(`${where}: id`);
    if (typeof pr.slug !== "string" || !SLUG_RE.test(pr.slug)) bad(`${where}: slug`);
    if (ids.has(pr.id as number)) bad(`повторяется id ${pr.id}`);
    if (slugs.has(pr.slug as string)) bad(`повторяется slug ${pr.slug}`);
    ids.add(pr.id as number);
    slugs.add(pr.slug as string);
    if (typeof pr.category !== "string" || !pr.category) bad(`${where}: category`);
    if (typeof pr.calories !== "number" || !Number.isFinite(pr.calories)) bad(`${where}: calories`);
    if (typeof pr.image !== "string") bad(`${where}: image`);
    if (!isObj(pr.names) || typeof pr.names.en !== "string" || !pr.names.en.trim()) bad(`${where}: names.en`);
  }

  for (const [slug, raw] of Object.entries(p.productDetails as Record<string, unknown>)) {
    if (!slugs.has(slug)) bad(`productDetails: нет продукта ${slug}`);
    const d = (isObj(raw) ? raw : {}) as Record<string, unknown>;
    if (!Array.isArray(d.macroNutrients) || !Array.isArray(d.microNutrients)) {
      bad(`productDetails.${slug}: нет macroNutrients/microNutrients`);
    }
    for (const n of [...(d.macroNutrients as unknown[]), ...(d.microNutrients as unknown[])]) {
      if (!isObj(n) || typeof n.amount !== "string" || typeof n.name !== "string") {
        bad(`productDetails.${slug}: нутриент без name/amount`);
      }
    }
  }
  for (const [loc, map] of Object.entries(p.productInfo as Record<string, unknown>)) {
    if (!isObj(map)) bad(`productInfo.${loc} не объект`);
    for (const [slug, doc] of Object.entries(map as Record<string, unknown>)) {
      if (!slugs.has(slug)) bad(`productInfo.${loc}: нет продукта ${slug}`);
      if (!isObj(doc) || typeof doc.title !== "string") bad(`productInfo.${loc}.${slug}: нет title`);
    }
  }
}

export function validateIndex(data: unknown): asserts data is PackIndex {
  if (!isObj(data) || data.format !== PACK_INDEX_FORMAT || !Array.isArray(data.packs)) {
    throw new PackError("invalid-format", "Некорректный список пакетов на сервере");
  }
}
