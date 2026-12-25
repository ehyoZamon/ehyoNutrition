/** Human-readable dietary-pattern layer above the raw product categories. */
export type FoodGroup =
  | "vegetables" | "fruit" | "whole-grains" | "legumes" | "nuts-seeds"
  | "fish-seafood" | "meat" | "dairy-eggs" | "other";

export const FOOD_GROUP_ORDER: FoodGroup[] = [
  "vegetables", "fruit", "whole-grains", "legumes", "nuts-seeds", "fish-seafood", "meat", "dairy-eggs",
];

export function foodGroupFor(category: string, name = ""): FoodGroup {
  const value = `${category} ${name}`.toLowerCase();
  if (/vegetable|зел|овощ/.test(value)) return "vegetables";
  if (/fruit|berry|фрукт|ягод/.test(value)) return "fruit";
  if (/legume|bean|lentil|pea|боб|чечев|горох/.test(value)) return "legumes";
  if (/nut|seed|орех|семен/.test(value)) return "nuts-seeds";
  if (/fish|seafood|salmon|tuna|рыб|морепр/.test(value)) return "fish-seafood";
  if (/grain|cereal|bread|rice|oat|пшениц|круп|хлеб|рис|овес/.test(value)) return "whole-grains";
  if (/dairy|egg|milk|cheese|яйц|молоч|сыр/.test(value)) return "dairy-eggs";
  if (/meat|poultry|beef|turkey|chicken|мяс|говяд|куриц|индейк/.test(value)) return "meat";
  return "other";
}

export function summarizeFoodGroups(entries: Iterable<{ productId: number; grams: number }>, products: Map<number, { category: string; name: string }>) {
  const grams = new Map<FoodGroup, number>();
  for (const entry of entries) {
    const product = products.get(entry.productId);
    if (!product || !Number.isFinite(entry.grams) || entry.grams <= 0) continue;
    const group = foodGroupFor(product.category, product.name);
    grams.set(group, (grams.get(group) ?? 0) + entry.grams);
  }
  return FOOD_GROUP_ORDER.map((group) => ({ group, grams: Math.round((grams.get(group) ?? 0) * 10) / 10 }));
}
