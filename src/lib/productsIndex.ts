// lib/productsIndex.ts
// Каталог продуктов для AddFoodSheet, страницы products, дневника и статистики.
//
// Весь каталог (~6000 продуктов) в память больше не грузится:
//   • поиск выполняется в SQLite (lib/catalog) и возвращает только лёгкие
//     «попадания» { id, category, rank } в нужном порядке;
//   • полные данные продуктов (название, картинка, калории…) догружаются по id —
//     только для видимой части списка (порциями по PAGE_SIZE) или для записей
//     дневника за выбранный день; загруженные продукты кешируются.
//
// Блюда пользователя (Create Food) живут в app_db и подмешиваются в поиск здесь же,
// по тем же правилам ранжирования, — поэтому их видят все экраны без отдельной логики.

import { useEffect, useMemo, useState } from "react";
import { CUSTOM_SLUG_PREFIX, loadCustomFoods, useCustomFoodsVersion } from "@/lib/customFoods";
import { onCatalogChanged, useCatalogVersion } from "@/lib/catalog/catalogEvents";
import {
  loadCatalogProductsByIds,
  loadCatalogProductsBySlugs,
  queryAllCatalogHits,
  queryCategoryCounts,
  querySearchHits,
  toCatalogLocale,
  type CatalogHit,
} from "@/lib/catalog/catalogQueries";

export type CatalogProduct = {
  id: number;
  name: string;
  category: string;
  calories: number;
  image: string;
  link: string;
  nutritionPercentile?: number;
  nutritionStars?: 1 | 2 | 3 | 4 | 5;
};

export type SearchHit = { id: number; category: string };

export const getSlug = (link: string) => link.substring(link.lastIndexOf("/") + 1);

// ё -> е, чтобы "мёд" находился по запросу "мед" (и наоборот).
// Та же нормализация лежит в product_names.name_search (scripts/build-catalog-db.mjs).
const normalize = (s: string) => s.toLowerCase().replace(/ё/g, "е");

export const tokenize = (query: string) => normalize(query).split(/\s+/).filter(Boolean);

// ---------------------------------------------------------------------------
// Продукты по id / slug — с кешем на локаль
// ---------------------------------------------------------------------------
const productCache = new Map<string, Map<number, CatalogProduct>>();

const cacheFor = (locale: string) => {
  const key = toCatalogLocale(locale);
  let map = productCache.get(key);
  if (!map) {
    map = new Map();
    productCache.set(key, map);
  }
  return map;
};

/** Продукты каталога по id (id <= 0 — свои блюда — пропускаются). */
export async function getCatalogProductsByIds(
  locale: string,
  ids: Iterable<number>
): Promise<Map<number, CatalogProduct>> {
  const cache = cacheFor(locale);
  const wanted = Array.from(new Set(ids)).filter((id) => id > 0);
  const missing = wanted.filter((id) => !cache.has(id));
  if (missing.length > 0) {
    const loaded = await loadCatalogProductsByIds(locale, missing);
    loaded.forEach((p, id) => cache.set(id, p));
  }
  const out = new Map<number, CatalogProduct>();
  for (const id of wanted) {
    const p = cache.get(id);
    if (p) out.set(id, p);
  }
  return out;
}

/** Продукты каталога по slug. Свои блюда ("custom-<n>") здесь не ищутся. */
export async function getCatalogProductsBySlugs(
  locale: string,
  slugs: Iterable<string>
): Promise<Map<string, CatalogProduct>> {
  const wanted = Array.from(new Set(slugs)).filter((s) => !s.startsWith(CUSTOM_SLUG_PREFIX));
  if (wanted.length === 0) return new Map();
  const found = await loadCatalogProductsBySlugs(locale, wanted);
  const cache = cacheFor(locale);
  found.forEach((p) => cache.set(p.id, p));
  return found;
}

// ---------------------------------------------------------------------------
// Поиск
// ---------------------------------------------------------------------------
let allHitsPromise: Promise<{ list: CatalogHit[]; categoryById: Map<number, string> }> | null = null;

/** Весь каталог в исходном порядке: только id и категории, один раз за сессию.
 *  Нужен для пустого запроса и чтобы знать категорию попаданий поиска. */
function loadAllHits() {
  if (!allHitsPromise) {
    allHitsPromise = queryAllCatalogHits().then((list) => ({
      list,
      categoryById: new Map(list.map((h) => [h.id, h.category])),
    }));
    allHitsPromise.catch(() => {
      allHitsPromise = null;
    });
  }
  return allHitsPromise;
}

type CustomProduct = CatalogProduct & { source?: string };

// Ранг своего блюда по тем же правилам, что и в SQL (по названию и тегу-источнику)
function rankCustom(p: CustomProduct, tokens: string[]): number | null {
  const name = normalize(p.name);
  const hay = `${name} ${normalize(p.source ?? "")}`;
  if (!tokens.every((t) => hay.includes(t))) return null;
  if (name.startsWith(tokens[0])) return 0;
  return tokens.every((t) => name.includes(t)) ? 1 : 2;
}

/**
 * Поиск: все слова запроса должны встретиться в названии или категории.
 * Порядок: название начинается с запроса -> слова есть в названии -> совпадение
 * только по категории; внутри групп свои блюда идут первыми, затем каталог в
 * исходном порядке. `categories` — необязательный фильтр по точной категории.
 */
export async function searchProductHits(
  locale: string,
  query: string,
  options: {
    categories?: readonly string[] | null;
    customFoods?: readonly CustomProduct[];
    /** false — не заполнять category у попаданий каталога (если группировка не нужна) */
    withCategory?: boolean;
  } = {}
): Promise<SearchHit[]> {
  const { categories = null, customFoods = [], withCategory = true } = options;
  const tokens = tokenize(query);
  const allow = categories ? new Set(categories) : null;

  let catalog: CatalogHit[];
  if (tokens.length === 0) {
    const { list } = await loadAllHits();
    catalog = allow ? list.filter((h) => allow.has(h.category)) : list;
  } else {
    const found = await querySearchHits(locale, tokens, categories);
    const categoryById = withCategory ? (await loadAllHits()).categoryById : null;
    catalog = found.map((h) => ({ id: h.id, rank: h.rank, category: categoryById?.get(h.id) ?? "" }));
  }

  const custom: CatalogHit[] = [];
  for (const p of customFoods) {
    if (allow && !allow.has(p.category)) continue;
    const rank = tokens.length === 0 ? 0 : rankCustom(p, tokens);
    if (rank !== null) custom.push({ id: p.id, category: p.category, rank });
  }

  // Склейка по рангам: в каждой группе — сначала свои блюда, потом каталог
  if (custom.length === 0) return catalog;
  const out: SearchHit[] = [];
  for (let rank = 0; rank <= 2; rank++) {
    for (const h of custom) if (h.rank === rank) out.push(h);
    for (const h of catalog) if (h.rank === rank) out.push(h);
  }
  return out;
}

/** Категории каталога для меню: по убыванию числа продуктов. */
let categoriesPromise: Promise<string[]> | null = null;
export function loadCatalogCategories(): Promise<string[]> {
  if (!categoriesPromise) {
    categoriesPromise = queryCategoryCounts().then((rows) => rows.map((r) => r.category));
    categoriesPromise.catch(() => {
      categoriesPromise = null;
    });
  }
  return categoriesPromise;
}

// Импортировали / удалили пакет продуктов — все кеши каталога устарели
onCatalogChanged(() => {
  productCache.clear();
  allHitsPromise = null;
  categoriesPromise = null;
});

/** Прогрев: первая страница пустого поиска (для мгновенного открытия списков). */
export async function prefetchProductSearch(locale: string, pageSize = 100): Promise<void> {
  const { list } = await loadAllHits();
  await getCatalogProductsByIds(
    locale,
    list.slice(0, pageSize).map((h) => h.id)
  );
}

// ---------------------------------------------------------------------------
// Хук для экранов со списком продуктов
// ---------------------------------------------------------------------------
export type ProductSearchState = {
  /** null — поиск ещё выполняется */
  hits: SearchHit[] | null;
  /** загруженные продукты (видимая часть + свои блюда) по id */
  products: Map<number, CatalogProduct>;
  /** свои блюда (если включены) */
  customFoods: CatalogProduct[];
};

/**
 * Выполняет поиск (при изменении запроса/категорий/языка/своих блюд) и догружает
 * полные данные для первых `visibleCount` попаданий.
 * `pinnedSlugs` — продукты, которые нужно поставить в начало при пустом запросе
 * (недавние в AddFoodSheet).
 */
export function useProductSearch(params: {
  locale: string;
  query: string;
  categories?: readonly string[] | null;
  includeCustom?: boolean;
  pinnedSlugs?: readonly string[];
  visibleCount: number;
  enabled?: boolean;
  /** нужна ли категория в попаданиях (для группировки списка) */
  withCategory?: boolean;
  /**
   * Порядок, в котором экран показывает попадания (например, группировка по
   * категориям). Данные догружаются именно в этом порядке — иначе видимая часть
   * списка и загруженная разойдутся. Должна быть стабильной (функция модуля).
   */
  arrange?: (hits: SearchHit[]) => SearchHit[];
}): ProductSearchState {
  const {
    locale,
    query,
    categories = null,
    includeCustom = true,
    pinnedSlugs,
    visibleCount,
    enabled = true,
    withCategory = true,
    arrange,
  } = params;

  const customVersion = useCustomFoodsVersion();
  // меняется после импорта/удаления пакета продуктов — поиск выполняется заново
  const catalogVersion = useCatalogVersion();
  const [custom, setCustom] = useState<{ key: string; list: CustomProduct[] } | null>(null);
  const customKey = `${locale}:${customVersion}:${includeCustom}`;

  // Свои блюда (их мало — грузим целиком)
  useEffect(() => {
    if (!enabled) return;
    if (!includeCustom) {
      setCustom({ key: customKey, list: [] });
      return;
    }
    let cancelled = false;
    loadCustomFoods(locale)
      .catch((e) => {
        console.error("Не удалось загрузить свои блюда:", e);
        return [] as CustomProduct[];
      })
      .then((list) => {
        if (!cancelled) setCustom({ key: customKey, list });
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, includeCustom, locale, customKey]);

  const customList = custom?.key === customKey ? custom.list : null;
  const categoriesKey = categories ? categories.join("\u0001") : "";
  const pinnedKey = pinnedSlugs ? pinnedSlugs.join("\u0001") : "";
  const searchKey = `${toCatalogLocale(locale)}|${query}|${categoriesKey}|${pinnedKey}|${customKey}|${withCategory}|${catalogVersion}`;

  const [result, setResult] = useState<{ key: string; hits: SearchHit[] } | null>(null);
  const [products, setProducts] = useState<{ locale: string; version: number; map: Map<number, CatalogProduct> }>({
    locale,
    version: catalogVersion,
    map: new Map(),
  });

  // Поиск
  useEffect(() => {
    if (!enabled || !customList) return;
    let cancelled = false;

    (async () => {
      let hits = await searchProductHits(locale, query, { categories, customFoods: customList, withCategory });

      // Закреплённые (недавние) — наверх, только при пустом запросе
      if (pinnedSlugs && pinnedSlugs.length > 0 && tokenize(query).length === 0) {
        const bySlug = await getCatalogProductsBySlugs(locale, pinnedSlugs);
        const customBySlug = new Map(customList.map((p) => [getSlug(p.link), p]));
        const allow = categories ? new Set(categories) : null;
        const pinned: SearchHit[] = [];
        const seen = new Set<number>();
        for (const slug of pinnedSlugs) {
          const p = customBySlug.get(slug) ?? bySlug.get(slug);
          if (!p || seen.has(p.id) || (allow && !allow.has(p.category))) continue;
          seen.add(p.id);
          pinned.push({ id: p.id, category: p.category });
        }
        if (pinned.length > 0) hits = pinned.concat(hits.filter((h) => !seen.has(h.id)));
      }
      return arrange ? arrange(hits) : hits;
    })()
      .then((hits) => {
        if (!cancelled) setResult({ key: searchKey, hits });
      })
      .catch((e) => console.error("Ошибка поиска продуктов:", e));

    return () => {
      cancelled = true;
    };
    // categories / pinnedSlugs учтены через searchKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, searchKey, customList]);

  const hits = result?.key === searchKey ? result.hits : null;

  // Догрузка полных данных для видимой части (hits уже в порядке показа — см. arrange)
  useEffect(() => {
    if (!enabled || !hits) return;
    const ids = hits.slice(0, visibleCount).map((h) => h.id).filter((id) => id > 0);
    let cancelled = false;
    getCatalogProductsByIds(locale, ids)
      .then((found) => {
        if (cancelled) return;
        setProducts((prev) => {
          const same = prev.locale === locale && prev.version === catalogVersion;
          const base = same ? prev.map : new Map<number, CatalogProduct>();
          let changed = !same;
          for (const id of ids) if (!base.has(id) && found.has(id)) changed = true;
          if (!changed) return prev;
          const map = new Map(base);
          found.forEach((p, id) => map.set(id, p));
          return { locale, version: catalogVersion, map };
        });
      })
      .catch((e) => console.error("Не удалось загрузить продукты:", e));
    return () => {
      cancelled = true;
    };
  }, [enabled, hits, visibleCount, locale, catalogVersion]);

  const merged = useMemo(() => {
    const fresh = products.locale === locale && products.version === catalogVersion;
    const map = new Map(fresh ? products.map : []);
    for (const p of customList ?? []) map.set(p.id, p);
    return map;
  }, [products, customList, locale, catalogVersion]);

  return { hits, products: merged, customFoods: customList ?? [] };
}

/**
 * Первые `count` попаданий, для которых данные уже загружены. Останавливается на
 * первом ещё не загруженном, чтобы порядок списка не «прыгал» при догрузке.
 */
export function takeLoaded(
  hits: readonly SearchHit[],
  products: Map<number, CatalogProduct>,
  count: number
): CatalogProduct[] {
  const out: CatalogProduct[] = [];
  for (let i = 0; i < hits.length && out.length < count; i++) {
    const p = products.get(hits[i].id);
    if (!p) break;
    out.push(p);
  }
  return out;
}
