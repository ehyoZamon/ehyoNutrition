// lib/micronutrientStats.ts
//
// Средний % от суточной нормы (DRI) по каждому витамину/минералу за период
// (7 или 30 дней) + сравнение с предыдущим периодом такой же длины.
//
// Правила расчёта:
//  - учитываются только дни, где есть хотя бы одна запись со статусом
//    "consumed" (пустые дни не занижают среднее — так же считает
//    "Avg. calories" в statsSummary);
//  - процент за день по нутриенту ограничен 100%: один день с 300% витамина A
//    не "компенсирует" три дня без него (та же логика, что и в
//    buildSection из lib/dailyValue.ts);
//  - процент за период = среднее дневных (ограниченных) процентов;
//  - общий процент секции = среднее по нутриентам, у которых есть норма;
//  - математика всегда на EN productDetails (см. комментарий в dailyValue.ts).

import { format, subDays } from "date-fns";

import { getDiaryEntriesInRange, groupEntriesByDate } from "@/lib/diary";
import { getCatalogProductsByIds } from "@/lib/productsIndex";
import { getCustomFoodsVersion, loadCustomFoods } from "@/lib/customFoods";
import { getCatalogVersion } from "@/lib/catalog/catalogEvents";
import {
  accumulateNutrients,
  computeDailyValueData,
  DiaryEntryInput,
  ProductLinkLookup,
  productSlugFromLink,
} from "@/lib/dailyValue";
import {
  DRIData,
  getRecommendedMg,
  loadVitaminDRI,
  resolveDRIContext,
  SimpleUserProfile,
} from "@/lib/nutritionDRI";
import { loadProductDetails, ProductDetail } from "@/lib/productDetail";
import {
  MINERAL_ITEMS,
  VITAMIN_PRIMARY,
  VITAMIN_SECONDARY,
} from "@/components/daily-value/dailyValueModule";

export type NutrientGroup = "vitamins" | "minerals";

export type NutrientStat = {
  key: string; // короткий ключ из dailyValueModule ("a", "iron", ...)
  label: string; // короткая подпись из dailyValueModule ("A", "B12", "Iron")
  slug: string; // канонический slug ("vitamin-a", "iron", ...)
  title: string; // англ. название из vitaminDRI.json — запасной вариант для подписи
  percent: number; // средний % нормы за период, 0..100
  delta: number | null; // изменение в п.п. к предыдущему периоду (null — нет данных)
};

export type GroupStats = {
  overall: number; // 0..100
  overallDelta: number | null;
  items: NutrientStat[]; // отсортированы по убыванию percent
};

export type MicronutrientStats = {
  loggedDays: number;
  totalDays: number;
  vitamins: GroupStats;
  minerals: GroupStats;
};

type PeriodAverages = {
  loggedDays: number;
  percentBySlug: Map<string, number>;
};

const vitaminItems = [...VITAMIN_PRIMARY, ...VITAMIN_SECONDARY].map((v) => ({
  key: v.key,
  label: v.label,
  slug: `vitamin-${v.key}`,
}));
const mineralItems = MINERAL_ITEMS.map((m) => ({ key: m.key, label: m.label, slug: m.key }));

const ALL_SLUGS = [...vitaminItems, ...mineralItems].map((i) => i.slug);

async function computePeriod(
  keys: string[],
  driData: DRIData,
  profile: SimpleUserProfile | null
): Promise<PeriodAverages> {
  // Один запрос за весь период вместо запроса на каждый день
  const rows = (await getDiaryEntriesInRange(keys[0], keys[keys.length - 1])).filter(
    (row) => (row.status || "consumed") === "consumed"
  );
  // Только продукты каталога, встречающиеся в периоде (свои блюда, как и раньше, не учитываются)
  const productMap: Map<number, ProductLinkLookup> = await getCatalogProductsByIds(
    "en",
    rows.map((r) => r.product_id)
  );
  const byDate = groupEntriesByDate(rows);

  const perDay: DiaryEntryInput[][] = [];
  for (const key of keys) {
    const dayRows = byDate.get(key);
    if (!dayRows) continue;

    const entries: DiaryEntryInput[] = [];
    for (const row of dayRows) {
      if (!productMap.has(row.product_id)) continue;
      entries.push({ productId: row.product_id, grams: row.amount });
    }
    if (entries.length > 0) perDay.push(entries);
  }

  if (perDay.length === 0) return { loggedDays: 0, percentBySlug: new Map() };

  const slugByProductId = new Map<number, string>();
  for (const day of perDay) {
    for (const e of day) {
      if (slugByProductId.has(e.productId)) continue;
      const product = productMap.get(e.productId);
      if (product) slugByProductId.set(e.productId, productSlugFromLink(product.link));
    }
  }

  const detailsBySlug = await loadProductDetails("en", slugByProductId.values());
  const detailsByProductId = new Map<number, ProductDetail | null>();
  slugByProductId.forEach((slug, productId) => {
    detailsByProductId.set(productId, detailsBySlug.get(slug) ?? null);
  });

  const ctx = resolveDRIContext(profile);
  const recommendedBySlug = new Map<string, number>();
  for (const slug of ALL_SLUGS) {
    const rec = getRecommendedMg(driData, slug, ctx);
    if (rec !== null && rec > 0) recommendedBySlug.set(slug, rec);
  }

  const sumBySlug = new Map<string, number>();
  for (const day of perDay) {
    const { mgById } = accumulateNutrients(day, detailsByProductId, slugByProductId);
    recommendedBySlug.forEach((rec, slug) => {
      const pct = Math.min(100, ((mgById.get(slug) ?? 0) / rec) * 100);
      sumBySlug.set(slug, (sumBySlug.get(slug) ?? 0) + pct);
    });
  }

  const percentBySlug = new Map<string, number>();
  sumBySlug.forEach((sum, slug) => percentBySlug.set(slug, sum / perDay.length));

  return { loggedDays: perDay.length, percentBySlug };
}

function average(values: number[]): number {
  return values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0;
}

export async function computeMicronutrientStats(params: {
  range: number;
  profile: SimpleUserProfile | null;
}): Promise<MicronutrientStats> {
  const { range, profile } = params;

  const today = new Date();
  const keyAt = (offset: number) => format(subDays(today, offset), "yyyy-MM-dd");
  // от старого дня к новому
  const currentKeys = Array.from({ length: range }, (_, i) => keyAt(range - 1 - i));
  const previousKeys = Array.from({ length: range }, (_, i) => keyAt(2 * range - 1 - i));

  const driData = await loadVitaminDRI();

  const current = await computePeriod(currentKeys, driData, profile);
  const previous = await computePeriod(previousKeys, driData, profile);
  const hasPrevious = previous.loggedDays > 0;

  const buildGroup = (items: { key: string; label: string; slug: string }[]): GroupStats => {
    const rows: NutrientStat[] = [];
    const currentValues: number[] = [];
    const previousValues: number[] = [];

    for (const { key, label, slug } of items) {
      const cur = current.percentBySlug.get(slug);
      if (cur === undefined) continue; // для этого нутриента нет нормы

      const prev = previous.percentBySlug.get(slug);
      currentValues.push(cur);
      if (prev !== undefined) previousValues.push(prev);

      rows.push({
        key,
        label,
        slug,
        title: driData[slug]?.title ?? key,
        percent: Math.round(cur),
        delta: hasPrevious && prev !== undefined ? Math.round(cur) - Math.round(prev) : null,
      });
    }

    rows.sort((a, b) => b.percent - a.percent);

    const overall = average(currentValues);
    const overallDelta = hasPrevious
      ? Math.round(overall) - Math.round(average(previousValues))
      : null;

    return { overall: Math.round(overall), overallDelta, items: rows };
  };

  return {
    loggedDays: current.loggedDays,
    totalDays: range,
    vitamins: buildGroup(vitaminItems),
    minerals: buildGroup(mineralItems),
  };
}

// ---------------------------------------------------------------------------
// Оценка дня — линия над лентой дней в дневнике
// ---------------------------------------------------------------------------

export type DayScore = {
  /** Сколько суточной нормы закрыто, 0..100 */
  percent: number;
  /** true — это прогноз по плану, а не съеденное */
  planned: boolean;
  /** Сегодня: сколько будет, если съесть и запланированное (если план что-то добавляет) */
  withPlan?: number;
};

// Дневник перечитывается после каждого действия, а меняется при этом один день:
// остальные берём отсюда. Ключ — содержимое дня и всё, что влияет на расчёт.
const scoreCache = new Map<string, DayScore>();
const SCORE_CACHE_MAX = 400;

/**
 * Процент дня = среднее трёх полос «Суточной нормы»: витамины, макронутриенты,
 * минералы. Те же числа, что пользователь видит под дневником, поэтому точку на
 * графике всегда можно проверить. Калории в оценку не входят.
 *
 * Прошлые дни — только съеденное; сегодня — съеденное (или план, если ещё
 * ничего не съедено); будущие — план. Дней без записей в результате нет:
 * «не записал» — это не «0 %».
 */
export async function computeDayScores(
  from: string,
  to: string,
  profile: SimpleUserProfile | null
): Promise<Map<string, DayScore>> {
  const rows = await getDiaryEntriesInRange(from, to);
  const products = new Map<number, ProductLinkLookup>(
    await getCatalogProductsByIds("en", rows.map((r) => r.product_id))
  );
  if (rows.some((r) => r.product_id < 0)) {
    for (const food of await loadCustomFoods("en")) products.set(food.id, food);
  }

  const today = format(new Date(), "yyyy-MM-dd");
  const base = [
    today,
    profile?.birthDate,
    profile?.gender,
    getCatalogVersion(),
    getCustomFoodsVersion(),
  ].join("|");

  const scores = await Promise.all(
    Array.from(groupEntriesByDate(rows), async ([date, dayRows]) => {
      const pick = (planned: boolean): DiaryEntryInput[] =>
        dayRows
          .filter((r) => (r.status === "planned") === planned && products.has(r.product_id))
          .map((r) => ({ productId: r.product_id, grams: r.amount }));

      const eaten = date > today ? [] : pick(false);
      const plan = date < today ? [] : pick(true);
      if (eaten.length === 0 && plan.length === 0) return null;

      const key = `${base}|${date}|${JSON.stringify([eaten, plan])}`;
      let score = scoreCache.get(key);
      if (!score) {
        const byPlan = eaten.length === 0;
        const d = await computeDailyValueData(byPlan ? plan : eaten, products, profile, byPlan ? [] : plan);
        const now =
          ((d.vitaminsOverallPercent ?? 0) + (d.macrosOverallPercent ?? 0) + (d.mineralsOverallPercent ?? 0)) / 3;
        const added =
          ((d.vitaminsOverallPlannedPercent ?? 0) +
            (d.macrosOverallPlannedPercent ?? 0) +
            (d.mineralsOverallPlannedPercent ?? 0)) /
          3;
        score = { percent: Math.round(now), planned: byPlan };
        if (Math.round(now + added) > score.percent) score.withPlan = Math.round(now + added);

        if (scoreCache.size >= SCORE_CACHE_MAX) scoreCache.clear();
        scoreCache.set(key, score);
      }
      return [date, score] as const;
    })
  );
  return new Map(scores.filter((x) => x !== null));
}
