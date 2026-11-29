// lib/catalog/catalogQueries.ts
//
// Все запросы к базе каталога в одном месте. Каждая функция возвращает данные
// ровно в той форме, в какой их раньше отдавал соответствующий JSON-файл, —
// поэтому остальной код (расчёт %DV, статистика, карточки) не поменялся.

import { catalogQuery, catalogQueryIn } from "./catalogDb";
import type { CatalogProduct } from "@/lib/productsIndex";
import type { ProductDetail, ProductNutrient } from "@/lib/productDetail";
import type { ProductInfoData } from "@/components/product-info/productInfoModule";
import type { VitaminDetail } from "@/types/details";

export type CatalogLocale = "en" | "ru";
export const toCatalogLocale = (locale: string): CatalogLocale => (locale === "ru" ? "ru" : "en");

// ---------------------------------------------------------------------------
// Продукты (бывш. src/data/<locale>/products.json)
// ---------------------------------------------------------------------------
type ProductRow = {
  id: number;
  slug: string;
  name: string;
  category: string;
  calories: number;
  image: string;
  source: string | null;
  nutrition_percentile: number | null;
  nutrition_stars: number | null;
};

function toCatalogProduct(r: ProductRow): CatalogProduct {
  const p: CatalogProduct & { favorite: boolean; source?: string } = {
    id: r.id,
    name: r.name,
    category: r.category,
    calories: r.calories,
    image: r.image,
    favorite: false,
    link: `/productinfo/${r.slug}`,
  };
  if (r.nutrition_percentile != null) p.nutritionPercentile = r.nutrition_percentile;
  if (r.nutrition_stars != null) p.nutritionStars = r.nutrition_stars as CatalogProduct["nutritionStars"];
  if (r.source != null) p.source = r.source;
  return p;
}

const PRODUCT_COLUMNS = `p.id, p.slug, n.name, p.category, p.calories, p.image, p.source,
  p.nutrition_percentile, p.nutrition_stars`;

/** Только нужные продукты по id (например, записи дневника за день). */
export async function loadCatalogProductsByIds(
  locale: string,
  ids: Iterable<number>
): Promise<Map<number, CatalogProduct>> {
  const unique = Array.from(new Set(ids)).filter((id) => id > 0);
  const rows = await catalogQueryIn<ProductRow>(
    `SELECT ${PRODUCT_COLUMNS}
       FROM products p
       JOIN product_names n ON n.product_id = p.id AND n.locale = ?
      WHERE p.id IN ({in})`,
    unique,
    [toCatalogLocale(locale)]
  );
  return new Map(rows.map((r) => [r.id, toCatalogProduct(r)]));
}

/** Продукты по slug (недавние в AddFoodSheet, состав своего блюда, картинка карточки). */
export async function loadCatalogProductsBySlugs(
  locale: string,
  slugs: Iterable<string>
): Promise<Map<string, CatalogProduct>> {
  const unique = Array.from(new Set(slugs));
  const rows = await catalogQueryIn<ProductRow>(
    `SELECT ${PRODUCT_COLUMNS}
       FROM products p
       JOIN product_names n ON n.product_id = p.id AND n.locale = ?
      WHERE p.slug IN ({in})`,
    unique,
    [toCatalogLocale(locale)]
  );
  return new Map(rows.map((r) => [r.slug, toCatalogProduct(r)]));
}

// ---------------------------------------------------------------------------
// Поиск. Возвращает только id + категорию + ранг (лёгкие строки), а полные
// данные продуктов экраны догружают порциями по id — для видимой части списка.
// ---------------------------------------------------------------------------
export type CatalogHit = { id: number; category: string; rank: number };

/** Весь каталог в исходном порядке (пустой запрос). */
export async function queryAllCatalogHits(): Promise<CatalogHit[]> {
  return catalogQuery<CatalogHit>(`SELECT id, category, 0 AS rank FROM products ORDER BY sort_order`);
}

/**
 * Все слова запроса (tokens — уже нормализованы: нижний регистр, ё -> е) должны
 * встретиться в названии или категории. rank: 0 — название начинается с первого
 * слова, 1 — все слова в названии, 2 — совпадение и по категории. Внутри ранга —
 * исходный порядок каталога. Ровно та же логика, что была в searchProducts().
 *
 * Результат приходит одной строкой "id:rank:sort,id:rank:sort,..." — через мост
 * Capacitor это в несколько раз меньше, чем тысячи объектов (запрос из одной буквы
 * находит почти весь каталог). Сортировка — в JS, по rank и sort.
 */
export async function querySearchHits(
  locale: string,
  tokens: readonly string[],
  categories?: readonly string[] | null
): Promise<{ id: number; rank: number }[]> {
  if (tokens.length === 0) throw new Error("querySearchHits: пустой запрос");
  if (categories && categories.length === 0) return [];
  const hay = `(n.name_search || ' ' || lower(p.category))`;
  const inName = tokens.map(() => `instr(n.name_search, ?) > 0`).join(" AND ");
  const inHay = tokens.map(() => `instr(${hay}, ?) > 0`).join(" AND ");
  const byCategory =
    categories && categories.length > 0 ? `AND p.category IN (${categories.map(() => "?").join(", ")})` : "";

  const rows = await catalogQuery<{ packed: string | null }>(
    `SELECT group_concat(id || ':' || rank || ':' || sort_order) AS packed FROM (
       SELECT p.id, p.sort_order,
              CASE WHEN substr(n.name_search, 1, ?) = ? THEN 0
                   WHEN ${inName} THEN 1
                   ELSE 2 END AS rank
         FROM products p
         JOIN product_names n ON n.product_id = p.id AND n.locale = ?
        WHERE ${inHay} ${byCategory}
     )`,
    [tokens[0].length, tokens[0], ...tokens, toCatalogLocale(locale), ...tokens, ...(categories ?? [])]
  );

  const packed = rows[0]?.packed;
  if (!packed) return [];
  const parsed = packed.split(",").map((part) => {
    const [id, rank, sort] = part.split(":");
    return { id: Number(id), rank: Number(rank), sort: Number(sort) };
  });
  parsed.sort((x, y) => x.rank - y.rank || x.sort - y.sort);
  return parsed.map(({ id, rank }) => ({ id, rank }));
}

/** Категории каталога по убыванию числа продуктов (при равенстве — по первому появлению). */
export async function queryCategoryCounts(): Promise<{ category: string; cnt: number }[]> {
  return catalogQuery<{ category: string; cnt: number }>(
    `SELECT category, COUNT(*) AS cnt FROM products GROUP BY category ORDER BY cnt DESC, MIN(sort_order)`
  );
}

// ---------------------------------------------------------------------------
// Детали продуктов (бывш. public/data/en/productDetails/<slug>.json)
// ---------------------------------------------------------------------------
type DetailRow = {
  id: number;
  slug: string;
  name: string;
  category: string;
  macro_title: string;
  micro_title: string;
  extra: string | null;
};
type NutrientRow = {
  detail_id: number;
  section: number;
  nutrient_id: string | number | null;
  slug: string;
  name: string;
  amount: string;
  extra: string | null;
};

const parseExtra = (extra: string | null) => (extra ? (JSON.parse(extra) as Record<string, unknown>) : null);

/** Грузит детали сразу для списка slug-ов (2 запроса на любой объём). */
export async function queryProductDetails(slugs: readonly string[]): Promise<Map<string, ProductDetail>> {
  const result = new Map<string, ProductDetail>();
  if (slugs.length === 0) return result;

  const heads = await catalogQueryIn<DetailRow>(
    `SELECT id, slug, name, category, macro_title, micro_title, extra
       FROM product_details WHERE slug IN ({in})`,
    slugs
  );
  if (heads.length === 0) return result;

  const nutrients = await catalogQueryIn<NutrientRow>(
    `SELECT n.detail_id, n.section, f.nutrient_id, f.slug, f.name, n.amount, n.extra
       FROM product_nutrients n
       JOIN nutrient_defs f ON f.id = n.nutrient
      WHERE n.detail_id IN ({in})
      ORDER BY n.detail_id, n.section, n.position`,
    heads.map((h) => h.id)
  );

  const byId = new Map<number, ProductDetail>();
  for (const h of heads) {
    const detail: ProductDetail = {
      slug: h.slug,
      name: h.name,
      category: h.category,
      macroTitle: h.macro_title,
      macroNutrients: [],
      microTitle: h.micro_title,
      microNutrients: [],
    };
    const extra = parseExtra(h.extra);
    if (extra) Object.assign(detail, extra);
    byId.set(h.id, detail);
    result.set(h.slug, detail);
  }

  for (const n of nutrients) {
    const detail = byId.get(n.detail_id);
    if (!detail) continue;
    const item = { id: n.nutrient_id, name: n.name, slug: n.slug, amount: n.amount } as ProductNutrient;
    if (n.nutrient_id == null) delete (item as Partial<ProductNutrient>).id;
    const extra = parseExtra(n.extra);
    if (extra) Object.assign(item, extra);
    (n.section === 0 ? detail.macroNutrients : detail.microNutrients).push(item);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Текстовые карточки (бывш. public/data/<locale>/productInfo-packed/<N>.json)
// ---------------------------------------------------------------------------
export async function queryProductInfo(locale: string, slug: string): Promise<ProductInfoData | null> {
  const rows = await catalogQuery<{ data: string }>(
    `SELECT data FROM product_info WHERE slug = ? AND locale = ?`,
    [slug, toCatalogLocale(locale)]
  );
  return rows[0] ? (JSON.parse(rows[0].data) as ProductInfoData) : null;
}

// ---------------------------------------------------------------------------
// Топ продуктов по нутриенту (бывш. public/data/topProducts.json)
// ---------------------------------------------------------------------------
export type TopIndexEntry = { slug: string; amount: string };

export async function queryTopProductsIndex(): Promise<Record<string, TopIndexEntry[]>> {
  const rows = await catalogQuery<{ nutrient_slug: string; product_slug: string; amount: string }>(
    `SELECT nutrient_slug, product_slug, amount FROM top_products ORDER BY nutrient_slug, position`
  );
  const index: Record<string, TopIndexEntry[]> = {};
  for (const r of rows) (index[r.nutrient_slug] ??= []).push({ slug: r.product_slug, amount: r.amount });
  return index;
}

// ---------------------------------------------------------------------------
// Витамины (бывш. src/data/<locale>/vitamins.json, vitaminDetails.json, en/vitaminDRI.json)
// ---------------------------------------------------------------------------
export type VitaminItem = {
  id: number;
  name: string;
  category: string;
  group: string;
  dailyValue: number | string;
  unit: string;
  benefit: string;
  image: string;
  favorite: boolean;
  link: string;
  organs?: string[];
};

type VitaminRow = {
  slug: string;
  id: number;
  name: string;
  category: string;
  grp: string;
  daily_value: number | string;
  unit: string;
  benefit: string;
  image: string;
  organs: string | null;
};

export async function queryVitamins(locale: string): Promise<VitaminItem[]> {
  const rows = await catalogQuery<VitaminRow>(
    `SELECT slug, id, name, category, grp, daily_value, unit, benefit, image, organs
       FROM vitamins WHERE locale = ? ORDER BY sort_order`,
    [toCatalogLocale(locale)]
  );
  return rows.map((r) => {
    const v: VitaminItem = {
      id: r.id,
      name: r.name,
      category: r.category,
      group: r.grp,
      dailyValue: r.daily_value,
      unit: r.unit,
      benefit: r.benefit,
      image: r.image,
      favorite: false,
      link: `/vitamininfo/${r.slug}`,
    };
    if (r.organs != null) v.organs = JSON.parse(r.organs) as string[];
    return v;
  });
}

/** Статья о витамине на нужном языке; если перевода нет — английская. */
export async function queryVitaminDetail(locale: string, slug: string): Promise<VitaminDetail | null> {
  const loc = toCatalogLocale(locale);
  const rows = await catalogQuery<{ locale: string; data: string }>(
    `SELECT locale, data FROM vitamin_details WHERE slug = ? AND locale IN (?, 'en')`,
    [slug, loc]
  );
  const row = rows.find((r) => r.locale === loc) ?? rows[0];
  return row ? (JSON.parse(row.data) as VitaminDetail) : null;
}

/** Все записи vitaminDRI.json: slug -> запись, в исходном порядке. */
export async function queryVitaminDRI<T>(): Promise<Record<string, T>> {
  const rows = await catalogQuery<{ slug: string; data: string }>(`SELECT slug, data FROM vitamin_dri ORDER BY id`);
  const out: Record<string, T> = {};
  for (const r of rows) out[r.slug] = JSON.parse(r.data) as T;
  return out;
}
