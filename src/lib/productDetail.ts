// lib/productDetail.ts
//
// Детали продуктов (нутриенты на 100 г / на порцию) читаются из справочной
// SQLite-базы каталога (lib/catalog), таблицы product_details + product_nutrients.
// Раньше это были файлы public/data/en/productDetails/<slug>.json — по fetch()
// на каждый продукт. Форма объекта ProductDetail осталась прежней.
//
// Ids inside macroNutrients / microNutrients are stable across locales — only
// the display "name" and the section titles are translated — so any code that
// matches on `id` (like nutritionDRI's slug lookups) doesn't need to care.
//
// Запросы, пришедшие в одном тике (например, Promise.all по записям дневника),
// склеиваются в один SQL-запрос WHERE slug IN (...), а результаты кешируются,
// поэтому повторное открытие продукта/дня мгновенное.

import { queryProductDetails } from "@/lib/catalog/catalogQueries";
import { onCatalogChanged } from "@/lib/catalog/catalogEvents";

export type ProductNutrient = {
  // "calories" is the only nutrient with a string id; every other row uses a
  // plain numeric row id (14, 28, ...) — `slug` is the stable string
  // identifier that actually matches vitaminDRI.json / dailyValueModule keys.
  id: string | number;
  name: string;
  slug: string;
  amount: string;
};

export type ProductDetail = {
  slug: string;
  name: string;
  category: string;
  macroTitle: string;
  macroNutrients: ProductNutrient[];
  microTitle: string;
  microNutrients: ProductNutrient[];
  /** Привычные порции: «1 яйцо», «1 тарелка» — граммы съедобной части */
  servings?: { ru: string; en: string; g: number }[];
  /** Состав блюда, посчитанного по рецепту: [slug, граммы] и вес готового */
  recipe?: { yield: number; items: [slug: string, grams: number][] };
};

export type ProductLocale = "en" | "ru";

/** Детали продуктов (нутриенты) ВСЕГДА берутся из английских данных —
 *  независимо от выбранного языка интерфейса. Список продуктов (названия)
 *  при этом по-прежнему зависит от локали. */

// Кеш ключится только по slug: язык интерфейса на загрузку не влияет.
const cache = new Map<string, Promise<ProductDetail | null>>();
onCatalogChanged(() => cache.clear()); // импортировали/удалили пакет продуктов

// --- склейка запросов одного тика в один SQL-запрос ---
type Pending = { resolve: (d: ProductDetail | null) => void };
let pending = new Map<string, Pending[]>();
let scheduled = false;

function flush() {
  scheduled = false;
  const batch = pending;
  pending = new Map();
  const slugs = Array.from(batch.keys());

  queryProductDetails(slugs)
    .then((found) => {
      for (const [slug, waiters] of batch) {
        const detail = found.get(slug) ?? null;
        if (!detail) {
          console.error(`Product detail not found for "${slug}"`);
          cache.delete(slug); // не держим в кеше неудачу
        }
        waiters.forEach((w) => w.resolve(detail));
      }
    })
    .catch((err) => {
      console.error(`Failed to load product details (${slugs.length})`, err);
      for (const [slug, waiters] of batch) {
        cache.delete(slug);
        waiters.forEach((w) => w.resolve(null));
      }
    });
}

function enqueue(slug: string): Promise<ProductDetail | null> {
  return new Promise((resolve) => {
    const list = pending.get(slug);
    if (list) list.push({ resolve });
    else pending.set(slug, [{ resolve }]);
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(flush);
    }
  });
}

export function loadProductDetail(
  // Параметр оставлен для совместимости с существующими вызовами и больше
  // НЕ влияет на то, какие данные грузятся.
  _locale: ProductLocale,
  slug: string
): Promise<ProductDetail | null> {
  // Блюда пользователя (Create Food): в каталоге их нет, состав считается из ингредиентов.
  // Динамический import — чтобы не было циклической зависимости с lib/customFoods.
  if (slug.startsWith("custom-")) {
    return import("./customFoods").then((m) => m.loadCustomProductDetail(slug));
  }

  let cached = cache.get(slug);
  if (!cached) {
    cached = enqueue(slug);
    cache.set(slug, cached);
  }
  return cached;
}

/** Loads several slugs in parallel, deduped, and returns them keyed by slug. */
export async function loadProductDetails(
  locale: ProductLocale,
  slugs: Iterable<string>
): Promise<Map<string, ProductDetail | null>> {
  const uniqueSlugs = Array.from(new Set(slugs));
  const entries = await Promise.all(
    uniqueSlugs.map(async (slug) => [slug, await loadProductDetail(locale, slug)] as const)
  );
  return new Map(entries);
}

/** Looks a nutrient up by its stable `slug` (e.g. "vitamin-a", "protein") — not
 *  `id`, which is just a numeric row id and isn't stable/meaningful to match on. */
export function findNutrientAmount(
  detail: ProductDetail | null | undefined,
  slug: string
): string | undefined {
  if (!detail) return undefined;
  return (
    detail.macroNutrients.find((n) => n.slug === slug)?.amount ??
    detail.microNutrients.find((n) => n.slug === slug)?.amount
  );
}