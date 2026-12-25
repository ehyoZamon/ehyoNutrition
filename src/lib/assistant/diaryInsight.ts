// lib/assistant/diaryInsight.ts
// Анализ дневника для помощника. Считает приложение, а не модель: цифры
// получаются точными, одинаковыми для любой модели и совпадают с «Суточной
// нормой» и «Статистикой» (те же данные и функции).
//
//   loadDays      — дни с едой, калориями, БЖУ и % нормы по нутриентам;
//   summarize     — средние за период, чего мало, чего много и из-за чего;
//   buildSnapshot — короткая сводка (сегодня / 7 / 30 дней), которая уходит
//                   модели с каждым вопросом: на большинство вопросов она
//                   отвечает сразу, без дополнительных запросов;
//   localHint     — готовая мысль по данным без ИИ (приветствие, подсказка).

import { addDays, format } from "date-fns";
import { getDiaryEntriesInRange, type DiaryEntryRow } from "@/lib/diary";
import { getCatalogProductsByIds, type CatalogProduct } from "@/lib/productsIndex";
import { loadCustomFoods } from "@/lib/customFoods";
import { accumulateNutrients, getTopProductsForNutrient, productSlugFromLink } from "@/lib/dailyValue";
import { loadProductDetails, type ProductDetail } from "@/lib/productDetail";
import { dailyCaloriesFor, getRecommendedMg, getULMg, loadVitaminDRI, resolveDRIContext } from "@/lib/nutritionDRI";
import { calcWaterGoalMl, getWaterInRange } from "@/lib/water";
import { estimateDailyKcal, getUserProfile, lifeStageOf, type LifeStage, type UserProfile } from "@/lib/userProfile";
import {
  MINERAL_ITEMS,
  VITAMIN_PRIMARY,
  VITAMIN_SECONDARY,
} from "@/components/daily-value/dailyValueModule";
import { getWeights, type WeightPoint } from "@/lib/weightLog";
import { avoidedFoods, loadAvoidRules, type MemoryItem } from "./memory";

export const ymd = (d: Date) => format(d, "yyyy-MM-dd");

/** Нутриенты, по которым судим «мало / хватает» (жиры и углеводы даём граммами). */
const TRACKED = [
  "protein",
  "fiber",
  ...[...VITAMIN_PRIMARY, ...VITAMIN_SECONDARY].map((v) => `vitamin-${v.key}`),
  ...MINERAL_ITEMS.map((m) => m.key as string),
];
/** Нутриент оцениваем, если он указан хотя бы у такой доли съеденных продуктов. */
const MIN_DATA_SHARE = 0.6;
const LOW_PERCENT = 70;
/** «Мало натрия» — не повод досаливать: в нехватку его не записываем. */
const NEVER_LOW = new Set(["sodium"]);
const isLow = ([slug, p]: [string, number]) => p < LOW_PERCENT && !NEVER_LOW.has(slug);

export type DayEntry = {
  id: number;
  productId: number;
  slug: string;
  name: string;
  category: string;
  grams: number;
  meal: string;
  kcal: number;
};

export type DayInsight = {
  date: string;
  eaten: DayEntry[];
  planned: DayEntry[];
  /** Итоги по выбранной части дня (съеденное или съеденное + план) */
  kcal: number;
  protein: number;
  fat: number;
  carbs: number;
  fiber: number;
  /** % нормы без ограничения сверху; нутриентов без данных в карте нет */
  percent: Map<string, number>;
  /** выше безопасного верхнего предела */
  over: string[];
};

type Loaded = { rows: DiaryEntryRow[]; foods: Map<number, CatalogProduct>; details: Map<string, ProductDetail | null> };

async function loadRows(from: string, to: string, locale: string): Promise<Loaded> {
  const rows = await getDiaryEntriesInRange(from, to);
  const foods = new Map(await getCatalogProductsByIds(locale, rows.map((r) => r.product_id)));
  if (rows.some((r) => r.product_id < 0)) {
    for (const food of await loadCustomFoods(locale)) foods.set(food.id, food);
  }
  const slugs = new Set<string>();
  for (const r of rows) {
    const food = foods.get(r.product_id);
    if (food) slugs.add(productSlugFromLink(food.link));
  }
  return { rows, foods, details: await loadProductDetails("en", slugs) };
}

/** withPlan — считать итоги дня вместе с запланированным. */
export async function loadDays(
  from: string,
  to: string,
  locale: string,
  profile: UserProfile | null,
  withPlan = false
): Promise<DayInsight[]> {
  const [{ rows, foods, details }, dri] = await Promise.all([loadRows(from, to, locale), loadVitaminDRI()]);
  const ctx = resolveDRIContext(profile);
  const norm = new Map(TRACKED.map((slug) => [slug, getRecommendedMg(dri, slug, ctx, dailyCaloriesFor(profile)) ?? 0]));
  // Пределы, которые касаются только добавок, для обычной еды не риск (см. dailyValue.ts)
  const limit = new Map(
    TRACKED.filter((s) => (dri[s] as { ulMode?: string } | undefined)?.ulMode !== "supplement_only").map((slug) => [
      slug,
      getULMg(dri, slug, ctx) ?? 0,
    ])
  );

  const byDate = new Map<string, DiaryEntryRow[]>();
  for (const r of rows) {
    const list = byDate.get(r.date);
    if (list) list.push(r);
    else byDate.set(r.date, [r]);
  }

  return Array.from(byDate, ([date, dayRows]) => {
    const toEntry = (r: DiaryEntryRow): DayEntry[] => {
      const food = foods.get(r.product_id);
      if (!food) return [];
      return [{
        id: r.id,
        productId: r.product_id,
        slug: productSlugFromLink(food.link),
        name: food.name,
        category: food.category,
        grams: r.amount,
        meal: r.meal,
        kcal: Math.round((food.calories * r.amount) / 100),
      }];
    };
    const eaten = dayRows.filter((r) => r.status !== "planned").flatMap(toEntry);
    const planned = dayRows.filter((r) => r.status === "planned").flatMap(toEntry);
    const counted = withPlan ? [...eaten, ...planned] : eaten;

    const slugById = new Map<number, string>();
    const detailById = new Map<number, ProductDetail | null>();
    for (const e of counted) {
      const slug = productSlugFromLink(foods.get(e.productId)!.link);
      slugById.set(e.productId, slug);
      detailById.set(e.productId, details.get(slug) ?? null);
    }
    const { mgById } = accumulateNutrients(counted, detailById, slugById);

    const percent = new Map<string, number>();
    const over: string[] = [];
    for (const slug of TRACKED) {
      const rec = norm.get(slug) ?? 0;
      if (rec <= 0) continue;
      // В базе не у всех продуктов есть все нутриенты: «нет данных» — это не «не хватает»
      const known = counted.filter((e) => {
        const d = detailById.get(e.productId);
        return d && [...d.macroNutrients, ...d.microNutrients].some((n) => n.slug === slug);
      }).length;
      if (counted.length === 0 || known / counted.length < MIN_DATA_SHARE) continue;
      const mg = mgById.get(slug) ?? 0;
      percent.set(slug, (mg / rec) * 100);
      const ul = limit.get(slug) ?? 0;
      if (ul > 0 && mg > ul) over.push(slug);
    }
    const g = (slug: string) => Math.round((mgById.get(slug) ?? 0) / 1000);
    return {
      date,
      eaten,
      planned,
      kcal: counted.reduce((s, e) => s + e.kcal, 0),
      protein: g("protein"),
      fat: g("fats"),
      carbs: g("carbohydrates"),
      fiber: g("fiber"),
      percent,
      over,
    };
  });
}

export type PeriodSummary = {
  loggedDays: number;
  totalDays: number;
  kcal: number;
  protein: number;
  fat: number;
  carbs: number;
  fiber: number;
  /** средний % нормы (день ограничен 100 %, как в «Статистике»), по возрастанию */
  coverage: [slug: string, percent: number][];
  /** нутриент -> сколько дней выше безопасного предела */
  over: [slug: string, days: number][];
  /** что даёт больше всего калорий: доля в % */
  topKcal: { name: string; share: number }[];
  /** что ест чаще всего: сколько дней */
  topDays: { name: string; days: number }[];
};

export function summarize(days: DayInsight[], totalDays: number): PeriodSummary {
  const logged = days.filter((d) => d.eaten.length > 0);
  const n = logged.length || 1;
  const avg = (pick: (d: DayInsight) => number) => Math.round(logged.reduce((s, d) => s + pick(d), 0) / n);

  const percents = new Map<string, number[]>();
  const over = new Map<string, number>();
  const kcalByFood = new Map<string, number>();
  const daysByFood = new Map<string, number>();
  for (const d of logged) {
    d.percent.forEach((p, slug) => {
      const list = percents.get(slug);
      if (list) list.push(Math.min(p, 100));
      else percents.set(slug, [Math.min(p, 100)]);
    });
    d.over.forEach((slug) => over.set(slug, (over.get(slug) ?? 0) + 1));
    for (const e of d.eaten) kcalByFood.set(e.name, (kcalByFood.get(e.name) ?? 0) + e.kcal);
    for (const name of new Set(d.eaten.map((e) => e.name))) daysByFood.set(name, (daysByFood.get(name) ?? 0) + 1);
  }
  const totalKcal = Array.from(kcalByFood.values()).reduce((a, b) => a + b, 0) || 1;
  const top = (map: Map<string, number>, count: number) =>
    Array.from(map).sort((a, b) => b[1] - a[1]).slice(0, count);

  return {
    loggedDays: logged.length,
    totalDays,
    kcal: avg((d) => d.kcal),
    protein: avg((d) => d.protein),
    fat: avg((d) => d.fat),
    carbs: avg((d) => d.carbs),
    fiber: avg((d) => d.fiber),
    coverage: Array.from(percents, ([slug, list]): [string, number] => [
      slug,
      Math.round(list.reduce((a, b) => a + b, 0) / list.length),
    ]).sort((a, b) => a[1] - b[1]),
    over: Array.from(over).sort((a, b) => b[1] - a[1]),
    topKcal: top(kcalByFood, 6).map(([name, kcal]) => ({ name, share: Math.round((kcal / totalKcal) * 100) })),
    topDays: top(daysByFood, 6).map(([name, count]) => ({ name, days: count })),
  };
}

// ---------- Текст для модели ----------
// Служебные слова — по-английски: так короче (меньше токенов) и понятно любой
// модели. Названия продуктов — на языке приложения.

const list = (items: string[], empty = "none") => (items.length ? items.join(", ") : empty);

export function entriesText(entries: DayEntry[]): string {
  const byMeal = new Map<string, string[]>();
  for (const e of entries) {
    const line = `${e.name} ${Math.round(e.grams)}g ${e.kcal}kcal #${e.id}`;
    const prev = byMeal.get(e.meal);
    if (prev) prev.push(line);
    else byMeal.set(e.meal, [line]);
  }
  return Array.from(byMeal, ([meal, lines]) => `${meal}: ${lines.join("; ")}`).join(" | ");
}

const macros = (x: { kcal: number; protein: number; fat: number; carbs: number; fiber: number }) =>
  `${x.kcal} kcal, protein ${x.protein}g, fat ${x.fat}g, carbs ${x.carbs}g, fiber ${x.fiber}g`;

export function dayText(day: DayInsight): string {
  const low = Array.from(day.percent).filter(isLow).sort((a, b) => a[1] - b[1]);
  const good = Array.from(day.percent).filter(([, p]) => p >= LOW_PERCENT).map(([s]) => s);
  return [
    `total: ${macros(day)}`,
    `% of daily norm, low: ${list(low.map(([s, p]) => `${s} ${Math.round(p)}%`))}`,
    `enough: ${list(good)}`,
    ...(day.over.length ? [`above the safe upper limit: ${list(day.over)}`] : []),
  ].join("\n");
}

export function periodText(s: PeriodSummary): string {
  if (s.loggedDays === 0) return "no entries";
  const low = s.coverage.filter(isLow);
  const good = s.coverage.filter(([, p]) => p >= LOW_PERCENT).map(([slug]) => slug);
  return [
    `logged ${s.loggedDays} of ${s.totalDays} days; average per logged day: ${macros(s)}`,
    `average % of norm, low: ${list(low.map(([slug, p]) => `${slug} ${p}%`))}`,
    `enough: ${list(good)}`,
    ...(s.over.length ? [`above the safe upper limit: ${list(s.over.map(([slug, d]) => `${slug} on ${d} days`))}`] : []),
    `most calories from: ${list(s.topKcal.map((x) => `${x.name} ${x.share}%`))}`,
    `eaten most often: ${list(s.topDays.map((x) => `${x.name} ${x.days} days`))}`,
  ].join("\n");
}

export function ageOf(profile: UserProfile | null, now = new Date()): number | null {
  if (!profile?.birthDate) return null;
  const b = new Date(profile.birthDate);
  if (Number.isNaN(b.getTime())) return null;
  const had = now.getMonth() > b.getMonth() || (now.getMonth() === b.getMonth() && now.getDate() >= b.getDate());
  return now.getFullYear() - b.getFullYear() - (had ? 0 : 1);
}

export type Insight = {
  profile: UserProfile | null;
  today: DayInsight | null;
  yesterday: DayInsight | null;
  week: PeriodSummary;
  month: PeriodSummary;
  plannedDates: string[];
  waterMl: number;
  waterGoalMl: number;
  /** История веса за 90 дней */
  weights: WeightPoint[];
};

/** Сегодня, прошлые 7 и 30 дней (без сегодня: день ещё не закончен). */
export async function loadInsight(locale: string, now = new Date()): Promise<Insight> {
  const profile = await getUserProfile();
  const today = ymd(now);
  const back = (n: number) => ymd(addDays(now, -n));
  const [days, water, weights] = await Promise.all([
    loadDays(back(30), ymd(addDays(now, 13)), locale, profile),
    getWaterInRange(today, today),
    getWeights(back(90)),
  ]);
  const past = days.filter((d) => d.date < today);
  return {
    profile,
    today: days.find((d) => d.date === today) ?? null,
    yesterday: past.find((d) => d.date === back(1)) ?? null,
    week: summarize(past.filter((d) => d.date >= back(7)), 7),
    month: summarize(past, 30),
    plannedDates: days.filter((d) => d.date >= today && d.planned.length > 0).map((d) => d.date),
    waterMl: water.get(today) ?? 0,
    waterGoalMl: calcWaterGoalMl(profile),
    weights,
  };
}

const STAGE_TEXT: Record<LifeStage, string> = {
  pregnant1: "PREGNANT, 1st trimester: norms are adjusted, no weight loss, check pregnancy food safety",
  pregnant2: "PREGNANT, 2nd trimester: norms are adjusted, no weight loss, check pregnancy food safety",
  pregnant3: "PREGNANT, 3rd trimester: norms are adjusted, no weight loss, check pregnancy food safety",
  lactating: "BREASTFEEDING: norms are adjusted, no strict diets",
};

export function buildSnapshot(insight: Insight, memory: MemoryItem[], page: string, now = new Date()): string {
  const { profile, today, yesterday, week, month } = insight;
  const age = ageOf(profile, now);
  const kcal = estimateDailyKcal(profile, now);
  const stage = lifeStageOf(profile);
  const person = profile
    ? [
        profile.gender,
        age !== null ? `${age} years` : "",
        profile.weightKg ? `${profile.weightKg} kg` : "",
        profile.heightCm ? `${profile.heightCm} cm` : "",
        `activity: ${profile.activity ?? "not set"}`,
        stage ? STAGE_TEXT[stage] : "",
      ].filter(Boolean).join(", ")
    : "unknown";

  return [
    `NOW: ${format(now, "yyyy-MM-dd EEEE HH:mm")}; screen: ${page}`,
    `USER: ${person}. ${
      age !== null && age < 18
        ? "UNDER 18: no calorie targets, no weight loss."
        : kcal
          ? `Rough daily energy need ~${kcal} kcal (an estimate, not a target).`
          : "Energy need unknown (profile incomplete)."
    }`,
    `MEMORY: ${memory.length ? memory.map((m) => `[${m.id}] ${m.kind}: ${m.text}`).join("; ") : "empty"}`,
    ...(insight.weights.length > 1
      ? [`WEIGHT LOG: ${[insight.weights[0], ...insight.weights.slice(1).slice(-3)].map((w) => `${w.date} ${w.kg} kg`).join(", ")}`]
      : []),
    `WATER TODAY: ${insight.waterMl} of ${insight.waterGoalMl} ml`,
    today && today.eaten.length
      ? `TODAY EATEN: ${entriesText(today.eaten)}\n${dayText(today)}`
      : "TODAY EATEN: nothing logged yet",
    ...(today?.planned.length ? [`TODAY PLANNED, not eaten yet: ${entriesText(today.planned)}`] : []),
    `YESTERDAY: ${yesterday?.eaten.length ? `${entriesText(yesterday.eaten)}\ntotal: ${macros(yesterday)}` : "nothing logged"}`,
    `LAST 7 DAYS (without today): ${periodText(week)}`,
    `LAST 30 DAYS (without today): ${periodText(month)}`,
    `DAYS THAT ALREADY HAVE A PLAN: ${list(insight.plannedDates)}`,
  ].join("\n");
}

// ---------- Подсказка без ИИ ----------

export type LocalHint =
  | { kind: "empty" } // в дневнике ещё ничего нет
  | { kind: "nothingToday"; low: string | null }
  | { kind: "over"; slug: string }
  | { kind: "low"; slug: string; percent: number }
  | { kind: "good" };

/** Одна главная мысль по данным. Ничего не стоит и работает без интернета. */
export function localHint(insight: Insight): LocalHint {
  const { today, week } = insight;
  // Витамин D почти всегда низкий у всех (его даёт солнце) — с него не начинаем
  const low = week.coverage.find(([slug, p]) => p < 50 && slug !== "vitamin-d" && !NEVER_LOW.has(slug));
  if (week.loggedDays === 0 && !today?.eaten.length) return { kind: "empty" };
  if (!today?.eaten.length) return { kind: "nothingToday", low: low?.[0] ?? null };
  if (today.over.length) return { kind: "over", slug: today.over[0] };
  if (week.loggedDays >= 3 && low) return { kind: "low", slug: low[0], percent: low[1] };
  return { kind: "good" };
}

// ---------- Письмо о прошедшей неделе (без ИИ) ----------

export type WeeklyLetter = {
  /** понедельник прошедшей недели — ключ письма */
  week: string;
  from: Date;
  to: Date;
  loggedDays: number;
  kcal: number;
  /** нутриент: было % -> стало %, если изменилось заметно */
  better: { slug: string; was: number; now: number }[];
  worse: { slug: string; was: number; now: number }[];
  low: { slug: string; percent: number }[];
  /** Цель на новую неделю и продукты, которыми её проще всего закрыть */
  goal: { slug: string; foods: string[] } | null;
};

const LETTER_KEY = "assistant_letter_week";
const lastMonday = (now: Date) => addDays(now, -((now.getDay() + 6) % 7) - 7);

/** Письмо за прошлую неделю человек уже получил. */
export const isLetterRead = (now = new Date()): boolean => localStorage.getItem(LETTER_KEY) === ymd(lastMonday(now));
export const markLetterRead = (week: string): void => localStorage.setItem(LETTER_KEY, week);

const MIN_LETTER_DAYS = 3;
const NOTICEABLE = 10;
/** Источник нутриента должен быть едой, а не щепоткой приправы */
const NOT_A_MEAL = /herb|spice|oil|fat|supplement|sugar|sauce/i;

/** Письмо за прошлую неделю (пн–вс) или null, если записей мало. */
export async function buildWeeklyLetter(locale: string, now = new Date()): Promise<WeeklyLetter | null> {
  const from = lastMonday(now);
  const to = addDays(from, 6);
  const profile = await getUserProfile();
  const days = await loadDays(ymd(addDays(from, -7)), ymd(to), locale, profile);
  const week = summarize(days.filter((d) => d.date >= ymd(from)), 7);
  if (week.loggedDays < MIN_LETTER_DAYS) return null;
  const before = summarize(days.filter((d) => d.date < ymd(from)), 7);

  const was = new Map(before.loggedDays >= MIN_LETTER_DAYS ? before.coverage : []);
  const changes = week.coverage
    .filter(([slug]) => was.has(slug) && !NEVER_LOW.has(slug))
    .map(([slug, p]) => ({ slug, was: was.get(slug)!, now: p }))
    .sort((a, b) => Math.abs(b.now - b.was) - Math.abs(a.now - a.was));
  const low = week.coverage.filter(isLow).map(([slug, percent]) => ({ slug, percent }));

  let goal: WeeklyLetter["goal"] = null;
  const rules = await loadAvoidRules(profile);
  // Витамин D едой почти не закрыть — целью недели его не ставим
  for (const { slug } of low.filter((l) => l.slug !== "vitamin-d").slice(0, 3)) {
    const top = await getTopProductsForNutrient(slug, locale === "ru" ? "ru" : "en", 12);
    const products = await getCatalogProductsByIds(locale, top.map((t) => t.productId));
    const avoided = await avoidedFoods(Array.from(products.values()), locale, rules);
    const foods = top
      .flatMap((t) => products.get(t.productId) ?? [])
      .filter((f) => !NOT_A_MEAL.test(f.category) && !avoided.has(f.id))
      .slice(0, 3)
      .map((f) => f.name);
    if (foods.length > 0) {
      goal = { slug, foods };
      break;
    }
  }
  return {
    week: ymd(from),
    from,
    to,
    loggedDays: week.loggedDays,
    kcal: week.kcal,
    better: changes.filter((c) => c.now - c.was >= NOTICEABLE).slice(0, 3),
    worse: changes.filter((c) => c.was - c.now >= NOTICEABLE).slice(0, 2),
    low: low.slice(0, 3),
    goal,
  };
}
