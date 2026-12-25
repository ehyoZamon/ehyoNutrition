// lib/shoppingList.ts
// Список покупок из плана питания. Блюда раскладываются на продукты: домашние —
// по рецепту из каталога, свои — по составу. Готовый вес пересчитывается в то, что
// продаётся: 540 г варёной гречки — это 200 г сухой.

import { getPlannedEntriesInRange } from "@/lib/diary";
import { getCatalogProductsByIds, getCatalogProductsBySlugs, type CatalogProduct } from "@/lib/productsIndex";
import { loadCustomFoodForEdit } from "@/lib/customFoods";
import { productSlugFromLink } from "@/lib/dailyValue";
import { loadProductDetails } from "@/lib/productDetail";

export type ShopItem = { key: string; name: string; amount: string; section: number };

/** Готовое -> что купить: во сколько раз меняется вес и как это называется в магазине. */
const BUY: Record<string, [factor: number, ru: string, en: string]> = {
  rice: [0.37, "Рис", "Rice"],
  "rice-white-cooked-no-added-fat": [0.37, "Рис", "Rice"],
  "buckwheat-groats": [0.37, "Гречка", "Buckwheat"],
  buckwheat: [1, "Гречка", "Buckwheat"],
  oats: [1, "Овсянка (хлопья)", "Oats"],
  "oatmeal-regular-or-quick-made-with-water-no-added-fat": [0.16, "Овсянка (хлопья)", "Oats"],
  "oatmeal-regular-or-quick-made-with-milk-no-added-fat": [0.16, "Овсянка (хлопья)", "Oats"],
  "cream-of-wheat-regular-or-quick-made-with-water-no-added-fat": [0.13, "Манная крупа", "Semolina"],
  semolina: [1, "Манная крупа", "Semolina"],
  millet: [0.35, "Пшено", "Millet"],
  quinoa: [0.35, "Киноа", "Quinoa"],
  "barley-groats": [0.33, "Перловка", "Pearl barley"],
  barley: [0.33, "Ячмень", "Barley"],
  lentils: [0.4, "Чечевица", "Lentils"],
  chickpeas: [0.42, "Нут", "Chickpeas"],
  "chickpeas-from-dried-no-added-fat": [0.42, "Нут", "Chickpeas"],
  beans: [0.42, "Фасоль", "Beans"],
  "beans-from-dried-ns-as-to-type-no-added-fat": [0.42, "Фасоль", "Beans"],
  "black-beans": [0.42, "Чёрная фасоль", "Black beans"],
  "mung-bean": [1, "Маш", "Mung beans"],
  "mung-beans-cooked": [0.4, "Маш", "Mung beans"],
  "whole-grain-pasta": [0.45, "Цельнозерновая паста", "Whole wheat pasta"],
  "noodles-cooked": [0.45, "Лапша или макароны", "Noodles or pasta"],
  potatoes: [1.1, "Картофель", "Potatoes"],
  "potato-boiled-from-fresh-peel-not-eaten-no-added-fat": [1.1, "Картофель", "Potatoes"],
  corn: [1, "Кукуруза", "Corn"],
  chicken: [1.35, "Курица", "Chicken"],
  "chicken-ns-as-to-part-baked-broiled-or-roasted-skin-not-eaten": [1.4, "Курица без кожи", "Skinless chicken"],
  turkey: [1.4, "Индейка", "Turkey"],
  "lean-beef": [1.4, "Говядина", "Beef"],
  "beef-stew-meat": [1.4, "Говядина", "Beef"],
  "beef-ground-raw": [1, "Говяжий фарш", "Minced beef"],
  mutton: [1.4, "Баранина", "Lamb"],
  "lamb-ns-as-to-cut": [1.4, "Баранина", "Lamb"],
  "duck-meat": [1.5, "Утка", "Duck"],
  "goat-meat": [1.4, "Козье мясо", "Goat meat"],
  "rabbit-raw": [1.4, "Кролик", "Rabbit"],
  "chicken-liver": [1.35, "Куриная печень", "Chicken liver"],
  tuna: [1.25, "Тунец", "Tuna"],
  "fish-cod-steamed": [1.25, "Белая рыба", "White fish"],
  "wheat-flour": [1, "Мука", "Flour"],
  // те же продукты под длинными названиями USDA
  "carrots-raw": [1.1, "Морковь", "Carrots"],
  carrot: [1.1, "Морковь", "Carrots"],
  "onions-raw": [1.1, "Лук репчатый", "Onions"],
  onion: [1.1, "Лук репчатый", "Onions"],
  "garlic-raw": [1.1, "Чеснок", "Garlic"],
  garlic: [1.1, "Чеснок", "Garlic"],
  "tomatoes-raw": [1, "Помидоры", "Tomatoes"],
  tomatoes: [1, "Помидоры", "Tomatoes"],
  "peppers-raw-nfs": [1.15, "Болгарский перец", "Bell pepper"],
  "bell-peppers": [1.15, "Болгарский перец", "Bell pepper"],
  "cabbage-green-raw": [1.1, "Капуста", "Cabbage"],
  cabbage: [1.1, "Капуста", "Cabbage"],
  "beets-raw": [1.1, "Свёкла", "Beetroot"],
  beetroot: [1.1, "Свёкла", "Beetroot"],
  "cucumber-raw": [1, "Огурцы", "Cucumbers"],
  cucumber: [1, "Огурцы", "Cucumbers"],
  "eggplant-raw": [1.1, "Баклажаны", "Eggplant"],
  eggplant: [1.1, "Баклажаны", "Eggplant"],
  "summer-squash-green-raw": [1.1, "Кабачки", "Courgettes"],
  "cilantro-raw": [1, "Зелень", "Fresh herbs"],
  "onions-green-raw": [1, "Зелёный лук", "Green onions"],
  "green-peas-canned-cooked-no-added-fat": [1, "Горошек консервированный", "Canned peas"],
  "vegetable-oil-nfs": [1, "Растительное масло", "Vegetable oil"],
  "sunflower-oil": [1, "Растительное масло", "Vegetable oil"],
  "butter-stick": [1, "Сливочное масло", "Butter"],
  butter: [1, "Сливочное масло", "Butter"],
  "egg-whole-raw": [1, "Яйца", "Eggs"],
  eggs: [1, "Яйца", "Eggs"],
  "sour-cream-regular": [1, "Сметана", "Sour cream"],
  "sour-cream": [1, "Сметана", "Sour cream"],
  "yogurt-whole-milk-plain": [1, "Йогурт натуральный", "Plain yogurt"],
  yogurt: [1, "Йогурт натуральный", "Plain yogurt"],
  "milk-whole": [1, "Молоко", "Milk"],
  milk: [1, "Молоко", "Milk"],
  "cheese-nfs": [1, "Сыр", "Cheese"],
  cheese: [1, "Сыр", "Cheese"],
  "bread-white": [1, "Хлеб белый", "White bread"],
  "sugar-nfs": [1, "Сахар", "Sugar"],
  "mayonnaise-regular": [1, "Майонез", "Mayonnaise"],
  "walnuts-excluding-honey-roasted": [1, "Грецкие орехи", "Walnuts"],
  walnuts: [1, "Грецкие орехи", "Walnuts"],
  "apricot-dried": [1, "Курага", "Dried apricots"],
  "dried-apricots": [1, "Курага", "Dried apricots"],
};
/** Есть дома у всех или не покупается. */
const SKIP = new Set(["salt", "water", "yeast"]);
const EGGS = new Set(["egg-whole-raw", "eggs"]);

/** Порядок, как в магазине: овощи, фрукты, мясо, рыба, молочное, крупы, остальное. */
const SECTIONS: RegExp[] = [
  /vegetab|carrot|onion|cabbage|broccoli|spinach|corn|herb|not included/i,
  /fruit|berr|apple|pear|peach/i,
  /meat|sausage|frankf/i,
  /seafood|fish/i,
  /dairy|egg|milk/i,
  /grain|bread|legume|oatmeal|rice|pasta/i,
];
const sectionOf = (category: string) => {
  const i = SECTIONS.findIndex((re) => re.test(category));
  return i === -1 ? SECTIONS.length : i;
};

const MAX_DEPTH = 3; // свои блюда могут состоять из домашних, те — из продуктов

export async function buildShoppingList(from: string, to: string, locale: string): Promise<ShopItem[]> {
  const ru = locale === "ru";
  const rows = await getPlannedEntriesInRange(from, to);
  const catalog = await getCatalogProductsByIds(locale, rows.map((r) => r.product_id).filter((id) => id > 0));

  // slug -> граммы; блюда раскладываем, пока не останутся только продукты
  const grams = new Map<string, number>();
  const add = (map: Map<string, number>, slug: string, g: number) => map.set(slug, (map.get(slug) ?? 0) + g);
  let queue = new Map<string, number>();
  for (const row of rows) {
    if (row.product_id > 0) {
      const food = catalog.get(row.product_id);
      if (food) add(queue, productSlugFromLink(food.link), row.amount);
      continue;
    }
    const custom = await loadCustomFoodForEdit(-row.product_id);
    const total = custom?.items.reduce((s, i) => s + i.grams, 0) ?? 0;
    if (custom && total > 0) for (const i of custom.items) add(queue, i.slug, (i.grams * row.amount) / total);
  }
  for (let depth = 0; depth < MAX_DEPTH && queue.size > 0; depth++) {
    const details = await loadProductDetails("en", queue.keys());
    const next = new Map<string, number>();
    queue.forEach((g, slug) => {
      const recipe = details.get(slug)?.recipe;
      if (recipe) for (const [part, weight] of recipe.items) add(next, part, (weight * g) / recipe.yield);
      else add(grams, slug, g);
    });
    queue = next;
  }

  const foods: Map<string, CatalogProduct> = await getCatalogProductsBySlugs(locale, Array.from(grams.keys()));
  const merged = new Map<string, { name: string; g: number; eggs: boolean; section: number }>();
  grams.forEach((g, slug) => {
    if (SKIP.has(slug)) return;
    const food = foods.get(slug);
    const buy = BUY[slug];
    const name = buy ? (ru ? buy[1] : buy[2]) : food?.name;
    if (!name) return;
    const item = merged.get(name) ?? { name, g: 0, eggs: EGGS.has(slug), section: sectionOf(food?.category ?? "") };
    item.g += g * (buy?.[0] ?? 1);
    merged.set(name, item);
  });

  const amount = (g: number, eggs: boolean) => {
    if (eggs) return `${Math.ceil(g / 55)} ${ru ? "шт." : "pcs"}`;
    const step = g < 100 ? 10 : 50;
    const rounded = Math.ceil(g / step) * step;
    return rounded >= 1000
      ? `${(rounded / 1000).toLocaleString(ru ? "ru" : "en", { maximumFractionDigits: 2 })} ${ru ? "кг" : "kg"}`
      : `${rounded} ${ru ? "г" : "g"}`;
  };
  return Array.from(merged.values())
    .sort((a, b) => a.section - b.section || a.name.localeCompare(b.name, locale))
    .map((i) => ({ key: i.name, name: i.name, amount: amount(i.g, i.eggs), section: i.section }));
}
