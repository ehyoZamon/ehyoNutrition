// lib/mealPlan.ts
// План питания на несколько дней вперёд — общие правила и данные для экранов
// дневника (components/food-diary/mealPlanner.tsx) и ИИ-помощника
// (lib/assistant/tools.ts).
//
// Хранение: обычные строки diary со status = 'planned' на нужную дату
// (см. addPlannedEntries / deletePlannedEntries в lib/diary.ts). Здесь —
// то, что нужно поверх них:
//   • buildUsualDraft / buildCopyDraft — черновик плана «как обычно» (из ваших же
//     прошлых завтраков, обедов…) или «как в этот день», без записи в базу;
//   • savePlanDraft / restorePlan — запись черновика и отмена («Отменить»);
//   • clearMealPlan — очистка плана за дни / приём пищи;
//   • getMealPlan   — чтение плана с названиями и калориями.

import { addDays, format, parseISO, isValid } from "date-fns";
import {
  addPlannedEntries,
  deletePlannedEntries,
  getDiaryEntriesInRange,
  getPlannedEntriesInRange,
  type PlannedEntryInput,
} from "./diary";
import { getCatalogProductsByIds } from "./productsIndex";
import { loadCustomFoods } from "./customFoods";

// ---------- Ограничения ----------

/** На сколько дней вперёд можно планировать (включая сегодня). */
export const PLAN_HORIZON_DAYS = 14;

export const PLAN_MEALS = ["breakfast", "lunch", "dinner", "snacks"] as const;
export type PlanMeal = (typeof PLAN_MEALS)[number];

export type PlanItem = { date: string; meal: PlanMeal; productId: number; grams: number };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ymd = (d: Date) => format(d, "yyyy-MM-dd");

/** Первая и последняя дата, на которые можно планировать. */
export function planDateBounds(now = new Date()): { min: string; max: string } {
  return { min: ymd(now), max: ymd(addDays(now, PLAN_HORIZON_DAYS - 1)) };
}

/** Можно ли планировать на эту дату (сегодня … сегодня + горизонт). */
export function isPlannableDate(date: string, now = new Date()): boolean {
  if (!DATE_RE.test(date) || !isValid(parseISO(date))) return false;
  const { min, max } = planDateBounds(now);
  return date >= min && date <= max;
}

export const isPlanMeal = (v: unknown): v is PlanMeal =>
  typeof v === "string" && (PLAN_MEALS as readonly string[]).includes(v);

// ---------- Продукты: каталог + свои блюда ----------

type FoodInfo = { id: number; name: string; kcalPer100: number; image: string };

async function resolveFoods(locale: string, ids: Iterable<number>): Promise<Map<number, FoodInfo>> {
  const unique = Array.from(new Set(ids));
  const out = new Map<number, FoodInfo>();

  const catalog = await getCatalogProductsByIds(locale, unique.filter((id) => id > 0));
  catalog.forEach((p, id) => out.set(id, { id, name: p.name, kcalPer100: p.calories, image: p.image }));

  if (unique.some((id) => id < 0)) {
    for (const p of await loadCustomFoods(locale)) {
      out.set(p.id, { id: p.id, name: p.name, kcalPer100: p.calories, image: p.image });
    }
  }
  return out;
}

/** Очищает план за даты (и, если указан, только за один приём пищи). */
export async function clearMealPlan(dates: string[], meal?: PlanMeal): Promise<number> {
  return deletePlannedEntries(dates.filter((d) => DATE_RE.test(d)), meal);
}

// ---------- Черновик плана ----------
// Черновик показывается пользователю до записи (components/food-diary/mealPlanner.tsx).
// Предложения ИИ удобно показывать так же: собрать PlanDraftItem[] и открыть
// тот же предпросмотр.

export type PlanDraftItem = PlanItem & { name: string; image: string; kcal: number };

/** Сколько последних дней смотрим, чтобы понять, как человек обычно ест. */
const USUAL_LOOKBACK_DAYS = 45;
/** Приём пищи попадает в план «как обычно», если он был хотя бы в 30 % дней. */
const USUAL_MIN_SHARE = 0.3;
/** Сколько разных вариантов одного приёма пищи чередуем. */
const USUAL_MAX_VARIANTS = 7;

const toDraft = (date: string, meal: PlanMeal, food: FoodInfo, grams: number): PlanDraftItem => ({
  date,
  meal,
  productId: food.id,
  grams,
  name: food.name,
  image: food.image,
  kcal: Math.round((food.kcalPer100 * grams) / 100),
});

/** Готовый приём пищи из истории: набор продуктов, который уже ели вместе. */
export type UsualMeals = {
  loggedDays: number;
  variants: Record<PlanMeal, { food: FoodInfo; grams: number }[][]>;
};

/**
 * Какими завтраками, обедами и ужинами человек питается на самом деле. Берём
 * приёмы пищи целиком, а не отдельные продукты, — поэтому в плане получаются
 * привычные сочетания, а не случайный набор. Частые — первыми, затем недавние.
 */
export async function loadUsualMeals(locale: string): Promise<UsualMeals> {
  const now = new Date();
  const rows = (
    await getDiaryEntriesInRange(ymd(addDays(now, -USUAL_LOOKBACK_DAYS)), ymd(addDays(now, -1)))
  ).filter((r) => (r.status || "consumed") === "consumed" && isPlanMeal(r.meal));
  const foods = await resolveFoods(locale, rows.map((r) => r.product_id));

  // "приём пищи|дата" -> продукты (повтор одного продукта складываем)
  const plates = new Map<string, Map<number, number>>();
  const loggedDates = new Set<string>();
  for (const r of rows) {
    if (!foods.has(r.product_id)) continue;
    loggedDates.add(r.date);
    const key = `${r.meal}|${r.date}`;
    const plate = plates.get(key) ?? new Map<number, number>();
    plate.set(r.product_id, (plate.get(r.product_id) ?? 0) + r.amount);
    plates.set(key, plate);
  }

  const variants = Object.fromEntries(PLAN_MEALS.map((m) => [m, []])) as unknown as UsualMeals["variants"];
  for (const meal of PLAN_MEALS) {
    const bySet = new Map<string, { count: number; last: string; plate: Map<number, number> }>();
    let days = 0;
    for (const [key, plate] of plates) {
      const [m, date] = key.split("|");
      if (m !== meal) continue;
      days += 1;
      const signature = Array.from(plate.keys()).sort((a, b) => a - b).join(",");
      const known = bySet.get(signature);
      if (!known) bySet.set(signature, { count: 1, last: date, plate });
      else {
        known.count += 1;
        if (date > known.last) Object.assign(known, { last: date, plate });
      }
    }
    if (days === 0 || days < loggedDates.size * USUAL_MIN_SHARE) continue;
    variants[meal] = Array.from(bySet.values())
      .sort((a, b) => b.count - a.count || (a.last < b.last ? 1 : -1))
      .slice(0, USUAL_MAX_VARIANTS)
      .map((v) => Array.from(v.plate, ([id, grams]) => ({ food: foods.get(id)!, grams })));
  }
  return { loggedDays: loggedDates.size, variants };
}

/**
 * Черновик «как обычно». Соседние дни получают разные варианты; shift
 * («Другой вариант») сдвигает выбор. Вариант зависит от самой даты, поэтому
 * добавление ещё одного дня не перетасовывает уже показанные.
 */
export function buildUsualDraft(usual: UsualMeals, dates: string[], shift = 0): PlanDraftItem[] {
  return dates.flatMap((date) => {
    const dayNumber = Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
    return PLAN_MEALS.flatMap((meal) => {
      const list = usual.variants[meal];
      if (list.length === 0) return [];
      return list[(dayNumber + shift) % list.length].map((x) => toDraft(date, meal, x.food, x.grams));
    });
  });
}

export type DayFood = { meal: PlanMeal; food: FoodInfo; grams: number };

/** Вся еда дня (съеденная и запланированная) — источник для «повторить день». */
export async function loadDayFoods(date: string, locale: string): Promise<DayFood[]> {
  const rows = await getDiaryEntriesInRange(date, date);
  const foods = await resolveFoods(locale, rows.map((r) => r.product_id));
  return rows.flatMap((r) => {
    const food = foods.get(r.product_id);
    // «Другое» (добавлено ночью на вкладке «Все») в плане ставим в перекусы
    return food ? [{ meal: isPlanMeal(r.meal) ? r.meal : "snacks", food, grams: r.amount }] : [];
  });
}

export function buildCopyDraft(source: DayFood[], dates: string[]): PlanDraftItem[] {
  return dates.flatMap((date) => source.map((x) => toDraft(date, x.meal, x.food, x.grams)));
}

/** Что уже занято в днях горизонта: чтобы не дублировать обед, который есть. */
export type BusyMeals = Map<string, { eaten: Set<string>; planned: Set<string> }>;

export async function loadBusyMeals(now = new Date()): Promise<BusyMeals> {
  const { min, max } = planDateBounds(now);
  const busy: BusyMeals = new Map();
  for (const r of await getDiaryEntriesInRange(min, max)) {
    const day = busy.get(r.date) ?? { eaten: new Set<string>(), planned: new Set<string>() };
    (r.status === "planned" ? day.planned : day.eaten).add(r.meal);
    busy.set(r.date, day);
  }
  return busy;
}

/**
 * Оставляет в черновике только то, что можно добавить без дублей: уже съеденные
 * приёмы пищи пропускаются всегда, запланированные — если план не заменяется.
 */
export function withoutBusyMeals(draft: PlanDraftItem[], busy: BusyMeals, replace: boolean): PlanDraftItem[] {
  return draft.filter((i) => {
    const day = busy.get(i.date);
    return !day || (!day.eaten.has(i.meal) && (replace || !day.planned.has(i.meal)));
  });
}

/** План дней «как был» — чтобы любое действие можно было отменить. */
export type PlanSnapshot = { dates: string[]; items: PlannedEntryInput[] };

export async function snapshotPlan(dates: string[]): Promise<PlanSnapshot> {
  if (dates.length === 0) return { dates, items: [] };
  const sorted = [...dates].sort();
  const wanted = new Set(dates);
  const rows = await getPlannedEntriesInRange(sorted[0], sorted[sorted.length - 1]);
  return {
    dates,
    items: rows
      .filter((r) => wanted.has(r.date))
      .map((r) => ({ productId: r.product_id, grams: r.amount, date: r.date, meal: r.meal })),
  };
}

export async function restorePlan(snapshot: PlanSnapshot): Promise<void> {
  await addPlannedEntries(snapshot.items, snapshot.dates);
}

/** Записывает черновик и возвращает снимок прежнего плана для «Отменить». */
export async function savePlanDraft(draft: PlanDraftItem[], replace: boolean): Promise<PlanSnapshot> {
  const dates = Array.from(new Set(draft.map((i) => i.date)));
  const before = await snapshotPlan(dates);
  await addPlannedEntries(
    draft.map(({ productId, grams, date, meal }) => ({ productId, grams, date, meal })),
    replace ? dates : []
  );
  return before;
}

// ---------- Чтение ----------

export type PlanDay = {
  date: string;
  kcal: number;
  items: { id: number; meal: string; productId: number; name: string; grams: number; kcal: number }[];
};

/** План за диапазон, сгруппированный по дням, с названиями и калориями. */
export async function getMealPlan(from: string, to: string, locale: string): Promise<PlanDay[]> {
  const rows = await getPlannedEntriesInRange(from, to);
  const foods = await resolveFoods(locale, rows.map((r) => r.product_id));

  const byDate = new Map<string, PlanDay>();
  for (const r of rows) {
    const food = foods.get(r.product_id);
    const kcal = food ? Math.round((food.kcalPer100 * r.amount) / 100) : 0;
    let day = byDate.get(r.date);
    if (!day) {
      day = { date: r.date, kcal: 0, items: [] };
      byDate.set(r.date, day);
    }
    day.kcal += kcal;
    day.items.push({
      id: r.id,
      meal: r.meal,
      productId: r.product_id,
      name: food?.name ?? "?",
      grams: r.amount,
      kcal,
    });
  }
  return Array.from(byDate.values());
}
