/** Bridges the existing JSON catalogue/DRI source to the pure nutrition engine. */
import { ProductDetail, ProductNutrient, loadProductDetails } from "@/lib/productDetail";
import {
  ASSUMED_DAILY_CALORIES,
  DRIData,
  SimpleUserProfile,
  getRecommendedMg,
  loadVitaminDRI,
  parseAmountToMg,
  resolveDRIContext,
} from "@/lib/nutritionDRI";
import {
  Food,
  Intake,
  NutritionRequirements,
  NutritionUser,
  analyzeNutrition,
  recommendFoods,
} from "@/lib/nutritionEngine";

export type CatalogueProduct = { id: number; name?: string; link: string };
export type DiaryNutritionInput = { id?: number; productId: number; grams: number; date?: string };

const macroSlugByLegacyKey: Record<string, string> = {
  fat: "fats",
  carbs: "carbohydrates",
};

function slugFromLink(link: string): string {
  return link.slice(link.lastIndexOf("/") + 1);
}

function caloriesFrom(detail: ProductDetail): number | undefined {
  const raw = detail.macroNutrients.find((nutrient) => nutrient.id === "calories")?.amount;
  if (!raw) return undefined;
  const value = Number.parseFloat(raw.replace(",", ".").replace(/[^\d.]/g, ""));
  return Number.isFinite(value) ? value : undefined;
}

function asFood(product: CatalogueProduct, detail: ProductDetail): Food {
  const nutrientsPer100g: Record<string, number> = {};
  for (const nutrient of [...detail.macroNutrients, ...detail.microNutrients] as ProductNutrient[]) {
    if (!nutrient.slug) continue;
    const amount = parseAmountToMg(nutrient.amount);
    if (amount !== null) nutrientsPer100g[nutrient.slug] = amount;
  }
  return {
    id: String(product.id),
    name: product.name ?? detail.name,
    category: detail.category,
    nutrientsPer100g,
    caloriesPer100g: caloriesFrom(detail),
  };
}

/** Builds requirements from the same DRI table used by the existing dashboard. */
export async function createRequirements(profile: SimpleUserProfile | null): Promise<NutritionRequirements> {
  const driData = await loadVitaminDRI();
  const ctx = resolveDRIContext(profile);
  const user: NutritionUser = {
    id: "local-user",
    gender: profile?.gender ?? "female",
    birthDate: profile?.birthDate ?? "",
  };
  const requirements = Object.values(driData as DRIData).flatMap((entry) => {
    const target = getRecommendedMg(driData, entry.slug, ctx, ASSUMED_DAILY_CALORIES);
    return target === null ? [] : [{ nutrient: { slug: entry.slug, name: entry.title, unit: "mg" as const }, target }];
  });
  return { user, source: "DRI", requirements, calorieTargetKcal: ASSUMED_DAILY_CALORIES };
}

async function loadFoodsForProducts(products: Iterable<CatalogueProduct>): Promise<Map<number, Food>> {
  const productList = Array.from(products);
  const details = await loadProductDetails("en", productList.map((product) => slugFromLink(product.link)));
  const foods = new Map<number, Food>();
  for (const product of productList) {
    const detail = details.get(slugFromLink(product.link));
    if (detail) foods.set(product.id, asFood(product, detail));
  }
  return foods;
}

/** Complete User → Requirements → Food → Intake → Coverage → Gap analysis. */
export async function analyzeDiaryNutrition(
  entries: Iterable<DiaryNutritionInput>,
  productMap: Map<number, CatalogueProduct>,
  profile: SimpleUserProfile | null
) {
  const entryList = Array.from(entries);
  const relevantProducts = new Map<number, CatalogueProduct>();
  entryList.forEach((entry) => {
    const product = productMap.get(entry.productId);
    if (product) relevantProducts.set(product.id, product);
  });
  const [requirements, foods] = await Promise.all([
    createRequirements(profile),
    loadFoodsForProducts(relevantProducts.values()),
  ]);
  const intakes: Intake[] = entryList.map((entry, index) => ({
    id: String(entry.id ?? index), foodId: String(entry.productId), grams: entry.grams, occurredOn: entry.date ?? "",
  }));
  return analyzeNutrition(requirements, foods.values(), intakes);
}

/** On-demand recommendation use case; catalogue loading is intentionally not part of daily rendering. */
export async function recommendForDiaryGaps(
  analysis: Awaited<ReturnType<typeof analyzeDiaryNutrition>>,
  products: Iterable<CatalogueProduct>,
  servingGrams = 100,
  limit = 5
) {
  const foods = await loadFoodsForProducts(products);
  return recommendFoods(analysis, foods.values(), servingGrams, limit);
}

export { macroSlugByLegacyKey };
