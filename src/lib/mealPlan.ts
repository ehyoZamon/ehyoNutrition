// lib/mealPlan.ts
// План питания на несколько дней вперёд — единая точка входа и для экрана
// дневника, и для будущего ИИ-чата («Составь план на день / на неделю»).
//
// Хранение: обычные строки diary со status = 'planned' на нужную дату
// (см. addPlannedEntries / deletePlannedEntries в lib/diary.ts). Здесь —
// то, что нужно поверх них:
//   • applyMealPlan     — проверка и запись готового плана (ИИ присылает JSON);
//   • buildUsualDraft / buildCopyDraft — черновик плана «как обычно» (из ваших же
//     прошлых завтраков, обедов…) или «как в этот день», без записи в базу;
//   • savePlanDraft / restorePlan — запись черновика и отмена («Отменить»);
//   • clearMealPlan     — очистка плана за дни / приём пищи;
//   • getMealPlan       — чтение плана с названиями и калориями;
//   • getEatingHistory  — компактная сводка того, что человек обычно ест;
//   • searchFoods       — поиск продуктов по каталогу и своим блюдам;
//   • MEAL_PLAN_TOOLS + runMealPlanTool — описание функций для LLM и их
//     исполнитель: чат передаёт модели MEAL_PLAN_TOOLS, а вызовы, которые
//     вернула модель, выполняет через runMealPlanTool.
//
// Всё выполняется на устройстве: модель видит только то, что вернули эти
// функции, и пишет в дневник только через applyMealPlan с проверками ниже.

import { addDays, format, parseISO, isValid } from "date-fns";
import {
  addPlannedEntries,
  deletePlannedEntries,
  getDiaryEntriesInRange,
  getPlannedEntriesInRange,
  type PlannedEntryInput,
} from "./diary";
import { getCatalogProductsByIds, searchProductHits } from "./productsIndex";
import { loadCustomFoods } from "./customFoods";
import { getUserProfile } from "./userProfile";
import { estimateDailyKcal } from "./statistics";

// ---------- Ограничения ----------

/** На сколько дней вперёд можно планировать (включая сегодня). */
export const PLAN_HORIZON_DAYS = 14;
/** Максимум блюд за один вызов applyMealPlan — защита от «бесконечного» ответа модели. */
export const PLAN_MAX_ITEMS = 120;
const GRAMS_MIN = 1;
const GRAMS_MAX = 2000;

export const PLAN_MEALS = ["breakfast", "lunch", "dinner", "snacks"] as const;
export type PlanMeal = (typeof PLAN_MEALS)[number];
export type PlanWriteMode = "append" | "replace";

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

const isPlanMeal = (v: unknown): v is PlanMeal =>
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

// ---------- Проверка ----------

export type PlanValidation = {
  items: PlanItem[];
  errors: { index: number; reason: string }[];
};

/**
 * Проверяет план «как пришёл» (в том числе из ответа модели): дата в пределах
 * горизонта, приём пищи из списка, граммы в разумных пределах, продукт
 * существует. Невалидные позиции не пишутся, но и не валят весь план.
 */
export async function validatePlanItems(raw: unknown, locale: string): Promise<PlanValidation> {
  const errors: PlanValidation["errors"] = [];
  if (!Array.isArray(raw)) return { items: [], errors: [{ index: -1, reason: "items must be an array" }] };
  if (raw.length > PLAN_MAX_ITEMS) {
    return { items: [], errors: [{ index: -1, reason: `too many items (max ${PLAN_MAX_ITEMS})` }] };
  }

  const draft: PlanItem[] = [];
  const draftIndex: number[] = [];
  raw.forEach((value, index) => {
    const v = (value ?? {}) as Record<string, unknown>;
    const date = typeof v.date === "string" ? v.date : "";
    const productId = Number(v.productId);
    const grams = Number(v.grams);

    if (!isPlannableDate(date)) return errors.push({ index, reason: "date out of range" });
    if (!isPlanMeal(v.meal)) return errors.push({ index, reason: "unknown meal" });
    if (!Number.isInteger(productId) || productId === 0) return errors.push({ index, reason: "bad productId" });
    if (!Number.isFinite(grams) || grams < GRAMS_MIN || grams > GRAMS_MAX) {
      return errors.push({ index, reason: `grams must be ${GRAMS_MIN}-${GRAMS_MAX}` });
    }

    draft.push({ date, meal: v.meal, productId, grams: Math.round(grams * 10) / 10 });
    draftIndex.push(index);
  });

  const known = await resolveFoods(locale, draft.map((i) => i.productId));
  const items: PlanItem[] = [];
  draft.forEach((item, k) => {
    if (known.has(item.productId)) items.push(item);
    else errors.push({ index: draftIndex[k], reason: "product not found" });
  });

  return { items, errors };
}

// ---------- Запись ----------

export type ApplyPlanResult = {
  added: number;
  dates: string[];
  rejected: PlanValidation["errors"];
};

/**
 * Записывает план. mode = "replace" сначала очищает план (только
 * запланированное, не съеденное) на тех датах, что есть в новом плане.
 */
export async function applyMealPlan(
  raw: unknown,
  options: { mode?: PlanWriteMode; locale: string }
): Promise<ApplyPlanResult> {
  const { items, errors } = await validatePlanItems(raw, options.locale);
  const dates = Array.from(new Set(items.map((i) => i.date))).sort();

  const added = await addPlannedEntries(
    items satisfies PlannedEntryInput[],
    options.mode === "replace" ? dates : []
  );
  return { added, dates, rejected: errors };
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

export type EatingHistory = {
  periodDays: number;
  loggedDays: number;
  avgKcal: number;
  /** Ориентир по профилю (Mifflin–St Jeor × 1.2) или null, если профиль неполный. */
  referenceKcal: number | null;
  /** Частые продукты по приёмам пищи — материал для плана «как я обычно ем». */
  meals: Record<
    PlanMeal,
    { productId: number; name: string; times: number; typicalGrams: number; kcalPer100: number }[]
  >;
  /** Даты в горизонте планирования, на которые план уже есть. */
  plannedDates: string[];
};

/**
 * Сводка последних N дней для ИИ: что и сколько человек обычно ест в каждый
 * приём пищи. Отдаём агрегаты, а не сырой дневник — это и короче для модели,
 * и меньше личных данных уходит на сервер.
 */
export async function getEatingHistory(
  options: { days?: number; locale: string; perMeal?: number }
): Promise<EatingHistory> {
  const days = Math.min(Math.max(options.days ?? 14, 1), 60);
  const perMeal = options.perMeal ?? 8;
  const now = new Date();
  const from = ymd(addDays(now, -days));
  const to = ymd(now);

  const rows = (await getDiaryEntriesInRange(from, to)).filter(
    (r) => (r.status || "consumed") === "consumed"
  );
  const foods = await resolveFoods(options.locale, rows.map((r) => r.product_id));

  const kcalByDay = new Map<string, number>();
  const stats = new Map<string, { productId: number; meal: PlanMeal; times: number; grams: number[] }>();

  for (const r of rows) {
    const food = foods.get(r.product_id);
    if (!food) continue;
    kcalByDay.set(r.date, (kcalByDay.get(r.date) ?? 0) + (food.kcalPer100 * r.amount) / 100);

    const meal: PlanMeal = isPlanMeal(r.meal) ? r.meal : "snacks";
    const key = `${meal}:${r.product_id}`;
    const s = stats.get(key) ?? { productId: r.product_id, meal, times: 0, grams: [] };
    s.times += 1;
    s.grams.push(r.amount);
    stats.set(key, s);
  }

  const median = (list: number[]) => {
    const sorted = [...list].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };

  const meals = Object.fromEntries(PLAN_MEALS.map((m) => [m, []])) as unknown as EatingHistory["meals"];
  for (const s of Array.from(stats.values()).sort((a, b) => b.times - a.times)) {
    const list = meals[s.meal];
    if (list.length >= perMeal) continue;
    const food = foods.get(s.productId)!;
    list.push({
      productId: s.productId,
      name: food.name,
      times: s.times,
      typicalGrams: Math.round(median(s.grams)),
      kcalPer100: food.kcalPer100,
    });
  }

  const kcalDays = Array.from(kcalByDay.values());
  const { min, max } = planDateBounds(now);
  const planned = await getPlannedEntriesInRange(min, max);

  return {
    periodDays: days,
    loggedDays: kcalDays.length,
    avgKcal: kcalDays.length ? Math.round(kcalDays.reduce((a, b) => a + b, 0) / kcalDays.length) : 0,
    referenceKcal: estimateDailyKcal(await getUserProfile(), now),
    meals,
    plannedDates: Array.from(new Set(planned.map((r) => r.date))),
  };
}

/** Поиск продуктов (каталог + свои блюда) — чтобы модель могла предложить новое. */
export async function searchFoods(
  query: string,
  locale: string,
  limit = 10
): Promise<{ productId: number; name: string; kcalPer100: number }[]> {
  const custom = await loadCustomFoods(locale);
  const hits = (await searchProductHits(locale, query, { customFoods: custom, withCategory: false })).slice(
    0,
    Math.min(Math.max(limit, 1), 25)
  );
  const foods = await resolveFoods(locale, hits.map((h) => h.id));
  return hits.flatMap((h) => {
    const f = foods.get(h.id);
    return f ? [{ productId: f.id, name: f.name, kcalPer100: f.kcalPer100 }] : [];
  });
}

// ---------- Функции для ИИ-чата ----------
// Формат — JSON Schema «tools» (OpenAI / Groq; у Anthropic то же самое
// лежит в поле input_schema). Модель не пишет в базу сама: она возвращает
// вызов, чат выполняет его через runMealPlanTool и отдаёт результат обратно.

export const MEAL_PLAN_TOOLS = [
  {
    type: "function",
    function: {
      name: "get_eating_history",
      description:
        "Summary of what the user usually eats: frequent products per meal with typical grams, average daily kcal and a reference kcal. Call this before building a plan.",
      parameters: {
        type: "object",
        properties: { days: { type: "integer", minimum: 1, maximum: 60, description: "Look-back period, default 14" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_products",
      description: "Find products in the app's food database. Use only productId values returned here or by get_eating_history.",
      parameters: {
        type: "object",
        properties: { query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 25 } },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_meal_plan",
      description: "Read the already planned meals for a date range (yyyy-MM-dd).",
      parameters: {
        type: "object",
        properties: { from: { type: "string" }, to: { type: "string" } },
        required: ["from", "to"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "apply_meal_plan",
      description: `Write planned meals into the diary. Dates: today up to ${PLAN_HORIZON_DAYS - 1} days ahead. mode "replace" first clears the existing plan on the dates present in items.`,
      parameters: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["append", "replace"] },
          items: {
            type: "array",
            maxItems: PLAN_MAX_ITEMS,
            items: {
              type: "object",
              properties: {
                date: { type: "string", description: "yyyy-MM-dd" },
                meal: { type: "string", enum: [...PLAN_MEALS] },
                productId: { type: "integer" },
                grams: { type: "number", minimum: GRAMS_MIN, maximum: GRAMS_MAX },
              },
              required: ["date", "meal", "productId", "grams"],
            },
          },
        },
        required: ["items"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "clear_meal_plan",
      description: "Remove planned (not eaten) meals on the given dates, optionally only one meal.",
      parameters: {
        type: "object",
        properties: {
          dates: { type: "array", items: { type: "string" } },
          meal: { type: "string", enum: [...PLAN_MEALS] },
        },
        required: ["dates"],
      },
    },
  },
] as const;

export type MealPlanToolName = (typeof MEAL_PLAN_TOOLS)[number]["function"]["name"];

/**
 * Выполняет вызов функции, который вернула модель. Аргументы приходят от
 * модели, поэтому каждый проверяется заново; ошибки возвращаются модели
 * текстом, а не бросаются.
 */
export async function runMealPlanTool(name: string, rawArgs: unknown, locale: string): Promise<unknown> {
  let args: Record<string, unknown> = {};
  try {
    args = (typeof rawArgs === "string" ? JSON.parse(rawArgs) : rawArgs ?? {}) as Record<string, unknown>;
  } catch {
    return { error: "arguments are not valid JSON" };
  }

  try {
    switch (name as MealPlanToolName) {
      case "get_eating_history":
        return await getEatingHistory({ days: Number(args.days) || 14, locale });
      case "search_products":
        return await searchFoods(String(args.query ?? ""), locale, Number(args.limit) || 10);
      case "get_meal_plan": {
        const from = String(args.from ?? "");
        const to = String(args.to ?? "");
        if (!DATE_RE.test(from) || !DATE_RE.test(to)) return { error: "from/to must be yyyy-MM-dd" };
        return await getMealPlan(from, to, locale);
      }
      case "apply_meal_plan":
        return await applyMealPlan(args.items, {
          mode: args.mode === "replace" ? "replace" : "append",
          locale,
        });
      case "clear_meal_plan": {
        const dates = Array.isArray(args.dates) ? args.dates.map(String) : [];
        return { removed: await clearMealPlan(dates, isPlanMeal(args.meal) ? args.meal : undefined) };
      }
      default:
        return { error: `unknown tool ${name}` };
    }
  } catch (e) {
    console.error("[mealPlan] tool failed:", name, e);
    return { error: "internal error" };
  }
}
