/**
 * Pure domain model for nutrition analysis. Values are normalized to mg
 * (except calories, which are kcal) before they enter this module. Keeping
 * the engine free of UI, SQLite and JSON imports makes it usable in the web
 * app, Capacitor app, or a future API without changing its rules.
 */

export type NutrientUnit = "mg" | "kcal";

export type NutritionUser = {
  id: string;
  birthDate: string;
  gender: "male" | "female";
};

export type Nutrient = {
  slug: string;
  name: string;
  unit: NutrientUnit;
};

export type NutrientRequirement = {
  nutrient: Nutrient;
  target: number;
  /** Optional upper limit; excess is surfaced separately from a deficit. */
  upperLimit?: number;
};

export type NutritionRequirements = {
  user: NutritionUser;
  source: "DRI" | "custom";
  requirements: NutrientRequirement[];
  calorieTargetKcal?: number;
};

/** Nutrient quantities expressed per 100 g of edible food. */
export type Food = {
  id: string;
  name: string;
  category?: string;
  nutrientsPer100g: Record<string, number>;
  caloriesPer100g?: number;
};

export type Intake = {
  id: string;
  foodId: string;
  grams: number;
  occurredOn: string;
};

export type NutrientCoverage = {
  nutrient: Nutrient;
  consumed: number;
  target: number;
  percent: number;
  status: "missing" | "below-target" | "covered" | "above-limit";
};

export type NutritionGap = {
  nutrient: Nutrient;
  missing: number;
  coveragePercent: number;
  severity: "high" | "medium" | "low";
};

export type NutritionRecommendation = {
  food: Food;
  servingGrams: number;
  closesGaps: Array<{ nutrient: Nutrient; contribution: number; percentOfGap: number }>;
  score: number;
};

export type NutritionAnalysis = {
  coverage: NutrientCoverage[];
  gaps: NutritionGap[];
  consumedByNutrient: Record<string, number>;
  consumedCaloriesKcal: number;
};

const round = (value: number) => Math.round(value * 1000) / 1000;

function validNonNegative(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

/** Aggregates a day (or any supplied time slice) of intake into coverage and gaps. */
export function analyzeNutrition(
  requirements: NutritionRequirements,
  foods: Iterable<Food>,
  intakes: Iterable<Intake>
): NutritionAnalysis {
  const foodsById = new Map(Array.from(foods, (food) => [food.id, food]));
  const consumedByNutrient: Record<string, number> = {};
  let consumedCaloriesKcal = 0;

  for (const intake of intakes) {
    if (!validNonNegative(intake.grams) || intake.grams === 0) continue;
    const food = foodsById.get(intake.foodId);
    if (!food) continue; // A deleted catalogue item must not break historical data.
    const factor = intake.grams / 100;
    if (food.caloriesPer100g !== undefined && validNonNegative(food.caloriesPer100g)) {
      consumedCaloriesKcal += food.caloriesPer100g * factor;
    }
    for (const [slug, amount] of Object.entries(food.nutrientsPer100g)) {
      if (!validNonNegative(amount)) continue;
      consumedByNutrient[slug] = (consumedByNutrient[slug] ?? 0) + amount * factor;
    }
  }

  const coverage: NutrientCoverage[] = requirements.requirements
    .filter((requirement) => requirement.target > 0 && Number.isFinite(requirement.target))
    .map((requirement) => {
      const consumed = consumedByNutrient[requirement.nutrient.slug] ?? 0;
      const percent = (consumed / requirement.target) * 100;
      const status: NutrientCoverage["status"] =
        consumed === 0
          ? "missing"
          : requirement.upperLimit !== undefined && consumed > requirement.upperLimit
            ? "above-limit"
            : percent >= 100
              ? "covered"
              : "below-target";
      return { nutrient: requirement.nutrient, consumed: round(consumed), target: requirement.target, percent, status };
    });

  const gaps: NutritionGap[] = coverage
    .filter((item) => item.percent < 100)
    .map((item) => {
      const ratio = item.percent / 100;
      return {
        nutrient: item.nutrient,
        missing: round(item.target - item.consumed),
        coveragePercent: item.percent,
        severity: (ratio < 0.25 ? "high" : ratio < 0.6 ? "medium" : "low") as NutritionGap["severity"],
      };
    })
    .sort((a, b) => a.coveragePercent - b.coveragePercent || b.missing - a.missing);

  return { coverage, gaps, consumedByNutrient, consumedCaloriesKcal: round(consumedCaloriesKcal) };
}

/**
 * Scores foods against the current gaps. A food only earns points for a
 * nutrient it can actually supply; no health claims are inferred here.
 */
export function recommendFoods(
  analysis: NutritionAnalysis,
  candidates: Iterable<Food>,
  servingGrams = 100,
  limit = 5
): NutritionRecommendation[] {
  if (!validNonNegative(servingGrams) || servingGrams === 0 || limit <= 0) return [];
  const factor = servingGrams / 100;

  return Array.from(candidates)
    .map((food) => {
      const closesGaps = analysis.gaps.flatMap((gap) => {
        const contribution = (food.nutrientsPer100g[gap.nutrient.slug] ?? 0) * factor;
        if (!validNonNegative(contribution) || contribution === 0) return [];
        return [{
          nutrient: gap.nutrient,
          contribution: round(contribution),
          percentOfGap: Math.min(100, (contribution / gap.missing) * 100),
        }];
      });
      // Larger unmet proportions and more severe gaps are deliberately worth more.
      const score = closesGaps.reduce((sum, closed) => {
        const gap = analysis.gaps.find((item) => item.nutrient.slug === closed.nutrient.slug)!;
        const severityWeight = gap.severity === "high" ? 3 : gap.severity === "medium" ? 2 : 1;
        return sum + closed.percentOfGap * severityWeight;
      }, 0);
      return { food, servingGrams, closesGaps, score };
    })
    .filter((recommendation) => recommendation.closesGaps.length > 0)
    .sort((a, b) => b.score - a.score || a.food.name.localeCompare(b.food.name))
    .slice(0, limit);
}
