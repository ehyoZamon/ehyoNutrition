// lib/assistant/tools.ts
// Что помощник умеет делать в приложении. Модель только просит («запиши план»),
// а выполняет и проверяет приложение: продукты существуют, граммы разумные,
// нежелательные продукты из памяти не проходят, съеденное не затирается.
// Поэтому правила не зависят от того, какая модель отвечает.
//
// Новая возможность = одна запись в TOOLS: описание для модели и run().

import { addDays } from "date-fns";
import { deleteDiaryRows, insertDiaryRows } from "@/lib/diary";
import {
  PLAN_HORIZON_DAYS,
  PLAN_MEALS,
  clearMealPlan,
  isPlanMeal,
  isPlannableDate,
  loadBusyMeals,
  restorePlan,
  savePlanDraft,
  snapshotPlan,
  withoutBusyMeals,
  type PlanDraftItem,
  type PlanMeal,
} from "@/lib/mealPlan";
import {
  getCatalogProductsByIds,
  getCatalogProductsBySlugs,
  searchProductHits,
  type CatalogProduct,
} from "@/lib/productsIndex";
import { loadCustomFoods } from "@/lib/customFoods";
import { getTopProductsForNutrient, productSlugFromLink } from "@/lib/dailyValue";
import { findNutrientAmount, loadProductDetails } from "@/lib/productDetail";
import { parseAmountToMg } from "@/lib/nutritionDRI";
import { getWaterByDate, setWaterByDate, WATER_MAX_ML } from "@/lib/water";
import { notifyDiaryChanged } from "@/lib/reminderEvents";
import { buildShoppingList } from "@/lib/shoppingList";
import { deleteWeight, getWeights, saveWeight } from "@/lib/weightLog";
import { isValidWeight, type UserProfile } from "@/lib/userProfile";
import { MEMORY_KINDS, addMemory, avoidedFoods, loadAvoidRules, removeMemory, saveMemory, loadMemory, type MemoryItem } from "./memory";
import { dayText, entriesText, loadDays, periodText, summarize, ymd, type Insight } from "./diaryInsight";

export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };

/** Карточка под ответом: что помощник сделал. undo — вернуть как было. */
export type ActionCard = {
  kind: "plan" | "diary" | "water" | "weight" | "memory" | "removed";
  /** plan: число дней; diary/removed: число записей; water: мл */
  count: number;
  rows?: { date?: string; meal: string; items: { name: string; grams: number }[]; kcal: number }[];
  text?: string;
  /** День, который открывает кнопка «Посмотреть» */
  date?: string;
  undo?: () => Promise<void>;
};

export type ToolContext = { locale: string; profile: UserProfile | null; insight: Insight };
export type ToolResult = { text: string; card?: ActionCard };
type Args = Record<string, unknown>;
type Tool = ToolSpec & { run: (args: Args, ctx: ToolContext) => Promise<ToolResult> };

const GRAMS_MAX = 2000;
const MIN_DAY_KCAL = 1200;
const MAX_DAY_KCAL = 5000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
});
const STR = { type: "string" };
const FOODS = { type: "array", items: STR, description: 'Foods as "id:grams", e.g. ["12:80","45:120"]' };

// ---------- продукты ----------

async function foodsByIds(locale: string, ids: number[]): Promise<Map<number, CatalogProduct>> {
  const out = new Map(await getCatalogProductsByIds(locale, ids.filter((id) => id > 0)));
  if (ids.some((id) => id < 0)) for (const f of await loadCustomFoods(locale)) out.set(f.id, f);
  return out;
}

/** "12:80" — основной формат; модели иногда присылают объект или массив, это тоже понимаем. */
function parseFood(raw: unknown): { id: number; grams: number } | null {
  let id: unknown;
  let grams: unknown;
  if (typeof raw === "string") [id, grams] = raw.replace(/[^\d:.\-]/g, "").split(":");
  else if (Array.isArray(raw)) [id, grams] = raw;
  else if (raw && typeof raw === "object") {
    const o = raw as Args;
    id = o.id ?? o.productId;
    grams = o.grams ?? o.g;
  }
  const n = Number(id);
  const g = Number(grams);
  return Number.isInteger(n) && n !== 0 && g >= 1 && g <= GRAMS_MAX ? { id: n, grams: Math.round(g) } : null;
}

/** Строки «id имя: ккал, Б/Ж/У, клетчатка на 100 г» — одна на продукт, чтобы список был коротким. */
async function foodLines(foods: CatalogProduct[], extra?: Map<number, string>): Promise<string> {
  const details = await loadProductDetails("en", foods.map((f) => productSlugFromLink(f.link)));
  return foods
    .map((f) => {
      const d = details.get(productSlugFromLink(f.link));
      const g = (slug: string) => Math.round((parseAmountToMg(findNutrientAmount(d, slug) ?? "") ?? 0) / 1000);
      const s = d?.servings?.[0];
      return `${f.id} ${f.name}: ${Math.round(f.calories)}kcal P${g("protein")} F${g("fats")} C${g("carbohydrates")} fib${g("fiber")}${
        s ? ` ${s.en}=${s.g}g` : ""
      }${
        extra?.get(f.id) ? ` ${extra.get(f.id)}` : ""
      }`;
    })
    .join("\n");
}

/** Простые продукты, из которых можно собрать день, даже если дневник пуст. */
const STAPLES = [
  "eggs", "oatmeal-regular-or-quick-made-with-milk-no-added-fat", "buckwheat-groats", "rice", "whole-wheat-bread", "whole-grain-pasta", "cottage-cheese", "yogurt", "kefir",
  "cheese", "plov-chicken", "borsch-beef", "shurpa", "buckwheat-with-beef", "syrniki", "vinegret", "lobio", "chicken", "turkey", "lean-beef", "salmon", "tuna", "lentils", "chickpeas", "beans", "potatoes",
  "carrot", "cabbage", "cucumber", "tomatoes", "bell-peppers", "broccoli", "spinach", "beetroot", "apples", "bananas",
  "oranges", "kiwi", "blueberries", "almonds", "walnuts", "olive-oil",
];

/** Продукты для плана: привычные человеку + богатые тем, чего не хватает + базовые. */
export async function planFoods(ctx: ToolContext): Promise<string> {
  const { locale, insight } = ctx;
  const memory = await loadAvoidRules(ctx.profile);
  const from = ymd(addDays(new Date(), -30));
  const recent = await loadDays(from, ymd(new Date()), locale, ctx.profile);

  const usage = new Map<number, { days: number; grams: number[]; meals: Map<string, number> }>();
  for (const day of recent) {
    for (const e of day.eaten) {
      const u = usage.get(e.productId) ?? { days: 0, grams: [], meals: new Map<string, number>() };
      u.days += 1;
      u.grams.push(e.grams);
      u.meals.set(e.meal, (u.meals.get(e.meal) ?? 0) + 1);
      usage.set(e.productId, u);
    }
  }
  const usualIds = Array.from(usage).sort((a, b) => b[1].days - a[1].days).slice(0, 18).map(([id]) => id);
  const note = new Map<number, string>();
  for (const id of usualIds) {
    const u = usage.get(id)!;
    const grams = [...u.grams].sort((a, b) => a - b)[Math.floor(u.grams.length / 2)];
    const meal = Array.from(u.meals).sort((a, b) => b[1] - a[1])[0][0];
    note.set(id, `(usual: ${Math.round(grams)}g, ${meal})`);
  }

  const lowSlugs = insight.week.coverage.filter(([s, p]) => p < 60 && s !== "sodium").slice(0, 4).map(([s]) => s);
  const rich = await Promise.all(
    lowSlugs.map(async (slug) => {
      const top = await getTopProductsForNutrient(slug, locale === "ru" ? "ru" : "en", 5);
      top.forEach((p) => note.set(p.productId, `${note.get(p.productId) ?? ""}(rich in ${slug})`));
      return top.map((p) => p.productId);
    })
  );

  const staples = await getCatalogProductsBySlugs(locale, STAPLES);
  const wanted = new Set([...usualIds, ...rich.flat(), ...STAPLES.flatMap((s) => staples.get(s)?.id ?? [])]);
  const foods = await foodsByIds(locale, Array.from(wanted));
  const avoided = await avoidedFoods(Array.from(foods.values()), locale, memory);
  const allowed = Array.from(wanted)
    .flatMap((id) => foods.get(id) ?? [])
    .filter((f) => !avoided.has(f.id))
    .slice(0, 55);
  return `id name: per 100 g\n${await foodLines(allowed, note)}`;
}

// ---------- проверка списка продуктов ----------

type Checked = { items: { food: CatalogProduct; grams: number }[]; problems: string[] };

async function checkFoods(raw: unknown, locale: string, memory: MemoryItem[]): Promise<Checked> {
  const problems: string[] = [];
  const parsed = (Array.isArray(raw) ? raw : raw ? [raw] : []).flatMap((value) => {
    const p = parseFood(value);
    if (!p) problems.push(`"${String(typeof value === "object" ? JSON.stringify(value) : value).slice(0, 40)}": expected "id:grams"`);
    return p ?? [];
  });
  const foods = await foodsByIds(locale, parsed.map((p) => p.id));
  const avoided = await avoidedFoods(Array.from(foods.values()), locale, memory);
  const items: Checked["items"] = [];
  for (const p of parsed) {
    const food = foods.get(p.id);
    if (!food) {
      problems.push(`id ${p.id}: no such food, use find_foods`);
      continue;
    }
    const rule = avoided.get(food.id);
    if (rule) problems.push(`${food.name}: must not be suggested to the user (${rule.text}), choose another food`);
    else items.push({ food, grams: p.grams });
  }
  return { items, problems };
}

const kcalOf = (food: CatalogProduct, grams: number) => Math.round((food.calories * grams) / 100);

// ---------- инструменты ----------

const TOOLS: Tool[] = [
  {
    name: "diary_report",
    description:
      "Exact diary data for any dates up to 62 days: totals, % of daily norms, what is low or too high. Up to 3 days: every entry with its #entry id. Longer: averages plus one line per day. Use when the data block is not enough.",
    parameters: obj({ from: { ...STR, description: "yyyy-MM-dd" }, to: { ...STR, description: "yyyy-MM-dd" } }, ["from", "to"]),
    async run(args, { locale, profile }) {
      const from = String(args.from ?? "");
      const to = String(args.to ?? "");
      if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) return { text: "error: from/to must be yyyy-MM-dd, from <= to" };
      const span = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
      if (span > 62) return { text: "error: at most 62 days" };
      const days = await loadDays(from, to, locale, profile);
      if (days.length === 0) return { text: "no entries in this period" };
      if (span <= 3) {
        return {
          text: days
            .map((d) =>
              [
                `${d.date} eaten: ${d.eaten.length ? entriesText(d.eaten) : "nothing"}`,
                ...(d.eaten.length ? [dayText(d)] : []),
                ...(d.planned.length ? [`planned: ${entriesText(d.planned)}`] : []),
              ].join("\n")
            )
            .join("\n\n"),
        };
      }
      const lines = days
        .filter((d) => d.eaten.length)
        .slice(-31)
        .map((d) => `${d.date}: ${d.kcal} kcal P${d.protein} F${d.fat} C${d.carbs} fib${d.fiber}`);
      return { text: `${periodText(summarize(days, span))}\nby day:\n${lines.join("\n")}` };
    },
  },
  {
    name: "find_foods",
    description:
      "Search the app's food database: by name (query) or the best sources of a nutrient (rich_in, e.g. fiber, iron, vitamin-c, protein). Returns ids for save_plan and log_food.",
    parameters: obj({ query: STR, rich_in: STR }),
    async run(args, { locale, profile }) {
      const memory = await loadAvoidRules(profile);
      const query = String(args.query ?? "").trim();
      const nutrient = String(args.rich_in ?? "").trim().toLowerCase().replace(/\s+/g, "-");
      let ids: number[] = [];
      const note = new Map<number, string>();
      if (nutrient) {
        const top = await getTopProductsForNutrient(nutrient, locale === "ru" ? "ru" : "en", 15);
        top.forEach((p) => note.set(p.productId, `${nutrient}: ${p.amountLabel}`));
        ids = top.map((p) => p.productId);
      }
      if (query) {
        const hits = await searchProductHits(locale, query, {
          customFoods: await loadCustomFoods(locale),
          withCategory: false,
        });
        const found = hits.slice(0, 12).map((h) => h.id);
        ids = nutrient && ids.length ? [...ids.filter((id) => found.includes(id)), ...found] : found;
      }
      const foods = await foodsByIds(locale, ids);
      const avoided = await avoidedFoods(Array.from(foods.values()), locale, memory);
      const ok = Array.from(new Set(ids)).flatMap((id) => foods.get(id) ?? []).filter((f) => !avoided.has(f.id)).slice(0, 12);
      return { text: ok.length ? `id name: per 100 g\n${await foodLines(ok, note)}` : "nothing found, try a simpler word" };
    },
  },
  {
    name: "plan_foods",
    description: "Foods for building a meal plan: the user's usual foods with usual portions, foods rich in what is low, and basic foods.",
    parameters: obj({}),
    run: async (_args, ctx) => ({ text: await planFoods(ctx) }),
  },
  {
    name: "save_plan",
    description: `Write planned meals into the diary, today up to ${PLAN_HORIZON_DAYS - 1} days ahead. Fills only empty meals unless replace is true (then the old plan of these days is replaced; eaten food is never touched). The user can undo.`,
    parameters: obj(
      {
        days: {
          type: "array",
          items: obj(
            { date: { ...STR, description: "yyyy-MM-dd" }, breakfast: FOODS, lunch: FOODS, dinner: FOODS, snacks: FOODS },
            ["date"]
          ),
        },
        replace: { type: "boolean" },
      },
      ["days"]
    ),
    async run(args, { locale, profile }) {
      const memory = await loadAvoidRules(profile);
      const rawDays = (Array.isArray(args.days) ? args.days : []) as Args[];
      const problems: string[] = [];
      const draft: PlanDraftItem[] = [];
      for (const day of rawDays.slice(0, PLAN_HORIZON_DAYS)) {
        const date = String(day?.date ?? "");
        if (!isPlannableDate(date)) {
          problems.push(`${date || "date"}: out of range`);
          continue;
        }
        for (const meal of PLAN_MEALS) {
          const checked = await checkFoods(day[meal], locale, memory);
          problems.push(...checked.problems.map((p) => `${date} ${meal}: ${p}`));
          for (const { food, grams } of checked.items) {
            draft.push({ date, meal, productId: food.id, grams, name: food.name, image: food.image, kcal: kcalOf(food, grams) });
          }
        }
      }
      if (problems.length) return { text: `nothing saved, fix and call again:\n${problems.slice(0, 12).join("\n")}` };

      const replace = args.replace === true;
      const items = withoutBusyMeals(draft, await loadBusyMeals(), replace);
      if (items.length === 0) {
        return { text: "nothing saved: these meals are already eaten or planned. If the user wants a new plan, call again with replace: true" };
      }

      // Не даём записать голодный или нереальный день, что бы ни предложила модель
      const dates = Array.from(new Set(items.map((i) => i.date))).sort();
      const now = await loadDays(dates[0], dates[dates.length - 1], locale, profile, !replace);
      for (const date of dates) {
        const added = items.filter((i) => i.date === date);
        const before = now.find((d) => d.date === date);
        const meals = new Set(added.map((i) => i.meal));
        const total = added.reduce((s, i) => s + i.kcal, before?.kcal ?? 0);
        if (meals.size >= 3 && total < MIN_DAY_KCAL) {
          return { text: `nothing saved: ${date} has only ${total} kcal, a full day must be at least ${MIN_DAY_KCAL}. Add food and call again` };
        }
        if (total > MAX_DAY_KCAL) return { text: `nothing saved: ${date} has ${total} kcal, check the grams` };
      }

      const snapshot = await savePlanDraft(items, replace);
      const after = await loadDays(dates[0], dates[dates.length - 1], locale, profile, true);
      const byDate = new Map(after.map((d) => [d.date, d]));
      const skipped = draft.length - items.length;
      return {
        text: [
          `saved ${items.length} foods for ${dates.length} days`,
          ...(skipped ? [`${skipped} foods skipped: those meals were already eaten or planned`] : []),
          ...dates.flatMap((date) => {
            const d = byDate.get(date);
            if (!d) return [];
            const low = Array.from(d.percent)
              .filter(([slug, p]) => p < 50 && slug !== "sodium")
              .sort((a, b) => a[1] - b[1])
              .slice(0, 4)
              .map(([slug, p]) => `${slug} ${Math.round(p)}%`);
            const over = d.over.length ? `, above the safe limit: ${d.over.join(", ")}` : "";
            return [`${date}: ${d.kcal} kcal P${d.protein} fib${d.fiber}, still low: ${low.join(", ") || "nothing"}${over}`];
          }),
        ].join("\n"),
        card: {
          kind: "plan",
          count: dates.length,
          date: dates[0],
          rows: dates.flatMap((date) =>
            PLAN_MEALS.flatMap((meal) => {
              const list = items.filter((i) => i.date === date && i.meal === meal);
              return list.length
                ? [{ date, meal, items: list.map(({ name, grams }) => ({ name, grams })), kcal: list.reduce((s, i) => s + i.kcal, 0) }]
                : [];
            })
          ),
          undo: () => restorePlan(snapshot),
        },
      };
    },
  },
  {
    name: "clear_plan",
    description: "Remove planned (not eaten) meals on the given dates; optionally only one meal. Only when the user asks.",
    parameters: obj({ dates: { type: "array", items: STR }, meal: { type: "string", enum: [...PLAN_MEALS] } }, ["dates"]),
    async run(args) {
      const dates = (Array.isArray(args.dates) ? args.dates : []).map(String).filter((d) => DATE_RE.test(d));
      const snapshot = await snapshotPlan(dates);
      const count = await clearMealPlan(dates, isPlanMeal(args.meal) ? args.meal : undefined);
      if (count === 0) return { text: "there was no plan on these dates" };
      return { text: `removed ${count} planned foods`, card: { kind: "removed", count, undo: () => restorePlan(snapshot) } };
    },
  },
  {
    name: "log_food",
    description: "Record food the user has already eaten. date: today by default, up to 7 days back.",
    parameters: obj({ foods: FOODS, meal: { type: "string", enum: [...PLAN_MEALS] }, date: STR }, ["foods", "meal"]),
    async run(args, { locale }) {
      const today = ymd(new Date());
      const date = args.date ? String(args.date) : today;
      if (!DATE_RE.test(date) || date > today || date < ymd(addDays(new Date(), -7))) {
        return { text: "error: date must be today or up to 7 days back" };
      }
      const meal: PlanMeal = isPlanMeal(args.meal) ? args.meal : "snacks";
      // Съеденное записываем как есть, даже если продукт из списка avoid: это факт
      const { items, problems } = await checkFoods(args.foods, locale, []);
      if (problems.length || items.length === 0) return { text: `nothing saved:\n${problems.join("\n") || "no foods"}` };
      const ids = await insertDiaryRows(
        items.map((i) => ({ product_id: i.food.id, amount: i.grams, date, meal, status: "consumed", from_plan: 0 }))
      );
      const kcal = items.reduce((s, i) => s + kcalOf(i.food, i.grams), 0);
      const names = items.map((i) => `${i.food.name} ${i.grams}`).join(", ");
      return {
        text: `saved as eaten on ${date}, ${meal}: ${names} g, ${kcal} kcal`,
        card: {
          kind: "diary",
          count: items.length,
          date,
          rows: [{ meal, items: items.map((i) => ({ name: i.food.name, grams: i.grams })), kcal }],
          undo: async () => {
            await deleteDiaryRows(ids);
          },
        },
      };
    },
  },
  {
    name: "delete_entries",
    description: "Delete diary entries by their #entry ids (from the data block or diary_report). Only when the user asks.",
    parameters: obj({ ids: { type: "array", items: { type: "integer" } } }, ["ids"]),
    async run(args, { locale }) {
      const ids = (Array.isArray(args.ids) ? args.ids : []).map((v) => Number(String(v).replace("#", ""))).filter(Number.isInteger);
      const rows = await deleteDiaryRows(ids.slice(0, 40));
      if (rows.length === 0) return { text: "no such entries" };
      const foods = await foodsByIds(locale, rows.map((r) => r.product_id));
      const names = rows.map((r) => `${foods.get(r.product_id)?.name ?? "?"} ${Math.round(r.amount)}`).join(", ");
      return {
        text: `deleted: ${names}`,
        card: {
          kind: "removed",
          count: rows.length,
          text: names,
          undo: async () => {
            await insertDiaryRows(rows);
          },
        },
      };
    },
  },
  {
    name: "log_water",
    description: "Add drunk water for today, in ml (a glass is 250).",
    parameters: obj({ ml: { type: "integer" } }, ["ml"]),
    async run(args) {
      const ml = Math.round(Number(args.ml));
      if (!(ml >= 10 && ml <= 3000)) return { text: "error: ml must be 10-3000" };
      const today = ymd(new Date());
      const before = await getWaterByDate(today);
      const total = Math.min(WATER_MAX_ML, before + ml);
      await setWaterByDate(today, total);
      notifyDiaryChanged();
      return {
        text: `saved, ${total} ml today`,
        card: {
          kind: "water",
          count: ml,
          undo: async () => {
            await setWaterByDate(today, before);
            notifyDiaryChanged();
          },
        },
      };
    },
  },
  {
    name: "log_weight",
    description: "Record the user's body weight for today, kg. Only when the user states it.",
    parameters: obj({ kg: { type: "number" } }, ["kg"]),
    async run(args) {
      const kg = Math.round(Number(args.kg) * 10) / 10;
      if (!isValidWeight(kg)) return { text: "error: kg must be 20-300" };
      const today = ymd(new Date());
      const before = (await getWeights(today)).find((w) => w.date === today);
      await saveWeight(today, kg);
      return {
        text: `saved, ${kg} kg today`,
        card: {
          kind: "weight",
          count: 1, // сам вес в аналитику не уходит
          text: `${kg} kg`,
          undo: () => (before ? saveWeight(today, before.kg) : deleteWeight(today)),
        },
      };
    },
  },
  {
    name: "shopping_list",
    description:
      "What to buy for the meals already planned in the diary, next N days including today (1-14). Raw and dry weights. The user also has this list with checkboxes in the diary, button Shopping list.",
    parameters: obj({ days: { type: "integer" } }),
    async run(args, { locale }) {
      const days = Math.min(PLAN_HORIZON_DAYS, Math.max(1, Math.round(Number(args.days) || 7)));
      const items = await buildShoppingList(ymd(new Date()), ymd(addDays(new Date(), days - 1)), locale);
      return { text: items.length ? items.map((i) => `${i.name} ${i.amount}`).join("; ") : "nothing is planned for these days" };
    },
  },
  {
    name: "remember",
    description:
      "Remember a lasting fact about the user: avoid (allergy, does not eat), like, goal, habit, note. For avoid, words is required: lowercase word stems found in food names, in Russian and in English, covering every such food (nuts: [\"орех\",\"миндал\",\"фундук\",\"кешью\",\"фисташ\",\"nut\",\"almond\",\"cashew\",\"pistachio\"]).",
    parameters: obj(
      { kind: { type: "string", enum: [...MEMORY_KINDS] }, text: STR, words: { type: "array", items: STR } },
      ["kind", "text"]
    ),
    async run(args) {
      const kind = MEMORY_KINDS.find((k) => k === args.kind) ?? "note";
      const text = String(args.text ?? "").trim();
      if (!text) return { text: "error: text is empty" };
      const words = (Array.isArray(args.words) ? args.words : []).map(String);
      if (kind === "avoid" && !words.some((w) => w.trim().length >= 3)) {
        return { text: "nothing saved: for avoid, pass words, the stems of all food names to exclude (3+ letters)" };
      }
      const before = await loadMemory();
      const item = await addMemory({ kind, text, words: kind === "avoid" ? words : undefined });
      return {
        text: `remembered as [${item.id}]`,
        card: { kind: "memory", count: 1, text: item.text, undo: () => saveMemory(before) },
      };
    },
  },
  {
    name: "forget",
    description: "Remove an item from memory by its id, e.g. m3.",
    parameters: obj({ id: STR }, ["id"]),
    async run(args) {
      const before = await loadMemory();
      const item = await removeMemory(String(args.id ?? "").replace(/[[\]]/g, ""));
      if (!item) return { text: "no such item" };
      return { text: `forgotten: ${item.text}`, card: { kind: "removed", count: 1, text: item.text, undo: () => saveMemory(before) } };
    },
  },
];

export const TOOL_SPECS: ToolSpec[] = TOOLS.map(({ name, description, parameters }) => ({ name, description, parameters }));

/** Выполняет вызов модели. Ошибка возвращается ей текстом — она может исправиться. */
export async function runTool(name: string, args: Args, ctx: ToolContext): Promise<ToolResult> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { text: `error: no tool ${name}` };
  if (args._invalid) return { text: "error: arguments are not valid JSON, call again" };
  try {
    return await tool.run(args, ctx);
  } catch (e) {
    console.error(`[assistant] ${name}:`, e);
    return { text: "error: the app could not do this" };
  }
}
