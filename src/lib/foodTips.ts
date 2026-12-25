// lib/foodTips.ts
// Подсказки о сочетаниях продуктов в сегодняшних приёмах пищи: что мешает или
// помогает усвоению. Считаются на телефоне по данным карточек, без ИИ.

import type { ProductDetail } from "@/lib/productDetail";
import { findNutrientAmount, loadProductDetails } from "@/lib/productDetail";
import { parseAmountToMg } from "@/lib/nutritionDRI";
import { getCatalogProductsBySlugs } from "@/lib/productsIndex";
import { getUserProfile } from "@/lib/userProfile";
import { avoidedFoods, loadMemory } from "@/lib/assistant/memory";
import { loadDays, ymd } from "@/lib/assistant/diaryInsight";

export type TipFood = { name: string; slug: string; category: string; grams: number; meal: string };
export type FoodTip = {
  kind: "teaIron" | "ironNeedsC" | "needsFat" | "ironWithC";
  /** продукт, о котором речь */
  food: string;
  meal: string;
  /** Чем дополнить (для ironNeedsC): без того, что человек просил не предлагать */
  add?: string[];
};

const DRINKS = /^(iced |black |green )?(tea|coffee)\b/i;
const NOT_TEA = /herbal|hibiscus|chamomile|ginger|creamer|cake|substitute|decaf/i;
const ANIMAL = /meat|seafood|sausage|frankf|burger|dairy|egg/i;

const PLANT_IRON_MG = 3; // заметная порция растительного железа за приём
const LITTLE_C_MG = 20;
const ENOUGH_C_MG = 40;
const BETA_CAROTENE_MG = 3;
const VITAMIN_K_MG = 0.1;
const LITTLE_FAT_MG = 4_000;

const PRIORITY: FoodTip["kind"][] = ["teaIron", "ironNeedsC", "needsFat", "ironWithC"];

/** Самая полезная подсказка по сегодняшней еде или null. */
function findFoodTip(foods: TipFood[], details: Map<string, ProductDetail | null>): FoodTip | null {
  const mg = (f: TipFood, nutrient: string) =>
    ((parseAmountToMg(findNutrientAmount(details.get(f.slug) ?? null, nutrient) ?? "") ?? 0) * f.grams) / 100;
  const biggest = (list: TipFood[], nutrient: string) =>
    list.reduce<TipFood | null>((best, f) => (!best || mg(f, nutrient) > mg(best, nutrient) ? f : best), null);
  const sum = (list: TipFood[], nutrient: string) => list.reduce((s, f) => s + mg(f, nutrient), 0);

  const tips: FoodTip[] = [];
  const meals = new Map<string, TipFood[]>();
  for (const f of foods) {
    if (f.meal === "uncategorized") continue; // неизвестно, что с чем ели
    meals.set(f.meal, [...(meals.get(f.meal) ?? []), f]);
  }
  meals.forEach((list, meal) => {
    const plants = list.filter((f) => !ANIMAL.test(f.category));
    const iron = sum(plants, "iron");
    const ironFood = biggest(plants, "iron");
    const vitaminC = sum(list, "vitamin-c");
    if (ironFood && iron >= PLANT_IRON_MG) {
      const hasDrink = list.some((f) => {
        const name = details.get(f.slug)?.name ?? f.slug.replace(/-/g, " ");
        return DRINKS.test(name) && !NOT_TEA.test(name);
      });
      if (hasDrink) tips.push({ kind: "teaIron", food: ironFood.name, meal });
      else if (vitaminC < LITTLE_C_MG) tips.push({ kind: "ironNeedsC", food: ironFood.name, meal });
      else if (vitaminC >= ENOUGH_C_MG) tips.push({ kind: "ironWithC", food: ironFood.name, meal });
    }
    if (sum(list, "fats") < LITTLE_FAT_MG) {
      const rich =
        sum(plants, "beta-carotene") >= BETA_CAROTENE_MG
          ? biggest(plants, "beta-carotene")
          : sum(plants, "vitamin-k") >= VITAMIN_K_MG
            ? biggest(plants, "vitamin-k")
            : null;
      if (rich) tips.push({ kind: "needsFat", food: rich.name, meal });
    }
  });
  return tips.sort((a, b) => PRIORITY.indexOf(a.kind) - PRIORITY.indexOf(b.kind))[0] ?? null;
}

const VITAMIN_C_FOODS = ["bell-peppers", "kiwi", "oranges", "tomatoes", "cabbage"];

/** Подсказка по сегодняшнему дневнику на языке приложения. */
export async function loadFoodTip(locale: string): Promise<FoodTip | null> {
  const today = ymd(new Date());
  const [day] = await loadDays(today, today, locale, await getUserProfile());
  if (!day?.eaten.length) return null;
  const tip = findFoodTip(day.eaten, await loadProductDetails("en", day.eaten.map((e) => e.slug)));
  if (tip?.kind !== "ironNeedsC") return tip;

  const [memory, foods] = await Promise.all([loadMemory(), getCatalogProductsBySlugs(locale, VITAMIN_C_FOODS)]);
  const avoided = await avoidedFoods(Array.from(foods.values()), locale, memory);
  const add = VITAMIN_C_FOODS.flatMap((slug) => foods.get(slug) ?? [])
    .filter((f) => !avoided.has(f.id))
    .slice(0, 3)
    .map((f) => f.name.toLowerCase());
  return add.length ? { ...tip, add } : null;
}
