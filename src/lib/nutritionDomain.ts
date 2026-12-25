/** Extension points retained separately from raw source data. No clinical targets are invented here. */
export type NutrientClass = "vitamin" | "mineral" | "macronutrient" | "amino-acid" | "fatty-acid";
export type ComponentClass = "carotenoid" | "polyphenol" | "flavonoid" | "phytosterol" | "other-bioactive";
export type NutritionDataSource = {
  provider: string;
  database?: string;
  dataType?: string;
  externalId?: string;
  updatedAt?: string;
};
export type FoodComponent = { slug: string; name: string; class: ComponentClass; amount: string };
export type CookingMethod = "raw" | "boiled" | "steamed" | "baked" | "fried" | "other";
export type RecipeIngredient = { foodId: number; grams: number; cookingMethod?: CookingMethod };
export type Recipe = { id: string; name: string; servings: number; ingredients: RecipeIngredient[] };
