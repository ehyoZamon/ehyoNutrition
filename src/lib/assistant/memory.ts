// lib/assistant/memory.ts
// Что помощник помнит о человеке: аллергии, вкусы, цели, привычки.
// Хранится только на устройстве; помощник видит память вместе со сводкой
// дневника, а человек — в чате («Память»), где любой пункт можно удалить.

import { Preferences } from "@capacitor/preferences";
import { getCatalogProductsByIds, type CatalogProduct } from "@/lib/productsIndex";
import { lifeStageOf, type UserProfile } from "@/lib/userProfile";

export const MEMORY_KINDS = ["avoid", "like", "goal", "habit", "note"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export type MemoryItem = {
  id: string; // "m1", "m2"… — короткий, чтобы модель могла на него сослаться
  kind: MemoryKind;
  text: string;
  /**
   * Только для avoid: начала слов в названиях продуктов ("орех", "миндал").
   * По ним приложение само отсеивает продукты, что бы ни предложила модель.
   */
  words?: string[];
  at: string; // yyyy-MM-dd
};

const KEY = "assistantMemory";
const MAX_ITEMS = 60;
const MAX_TEXT = 200;

export async function loadMemory(): Promise<MemoryItem[]> {
  const { value } = await Preferences.get({ key: KEY });
  if (!value) return [];
  try {
    const list = JSON.parse(value) as MemoryItem[];
    return Array.isArray(list) ? list.filter((m) => m && typeof m.text === "string") : [];
  } catch {
    return [];
  }
}

export async function saveMemory(items: MemoryItem[]): Promise<void> {
  // Места не хватает — уходят самые старые заметки, но не аллергии и запреты
  let extra = items.length - MAX_ITEMS;
  const kept = extra > 0 ? items.filter((m) => m.kind === "avoid" || extra-- <= 0) : items;
  await Preferences.set({ key: KEY, value: JSON.stringify(kept) });
}

const normalize = (s: string) => s.toLowerCase().replace(/ё/g, "е").trim();

export async function addMemory(input: { kind: MemoryKind; text: string; words?: string[] }): Promise<MemoryItem> {
  const items = await loadMemory();
  const text = input.text.trim().slice(0, MAX_TEXT);
  const same = items.find((m) => m.kind === input.kind && normalize(m.text) === normalize(text));
  const words = (input.words ?? []).map(normalize).filter((w) => w.length >= 3).slice(0, 25);

  const nextId = Math.max(0, ...items.map((m) => Number(m.id.slice(1)) || 0)) + 1;
  const item: MemoryItem = {
    id: same?.id ?? `m${nextId}`,
    kind: input.kind,
    text,
    ...(words.length ? { words } : {}),
    at: new Date().toISOString().slice(0, 10),
  };
  await saveMemory([...items.filter((m) => m !== same), item]);
  return item;
}

export async function removeMemory(id: string): Promise<MemoryItem | null> {
  const items = await loadMemory();
  const found = items.find((m) => m.id === id) ?? null;
  if (found) await saveMemory(items.filter((m) => m !== found));
  return found;
}

/** Пункт памяти, из-за которого продукт нельзя предлагать, или null. */
export function avoidedBy(
  memory: MemoryItem[],
  product: { name: string; category?: string }
): MemoryItem | null {
  const hay = normalize(`${product.name} ${product.category ?? ""}`);
  return memory.find((m) => m.kind === "avoid" && m.words?.some((w) => hay.includes(w))) ?? null;
}

/**
 * При беременности не предлагаем печень (очень много витамина A), рыбу с ртутью,
 * сырую рыбу и икру. Слова английские: названия сверяются на обоих языках.
 */
const PREGNANCY_RULE: MemoryItem = {
  id: "pregnancy",
  kind: "avoid",
  text: "not safe in pregnancy",
  words: ["liver", "swordfish", "shark", "king mackerel", "tilefish", "bigeye", "sushi", "sashimi", "caviar"],
  at: "",
};

/** Всё, что нельзя предлагать этому человеку: его просьбы и ограничения при беременности. */
export async function loadAvoidRules(profile: UserProfile | null): Promise<MemoryItem[]> {
  const memory = await loadMemory();
  return lifeStageOf(profile)?.startsWith("pregnant") ? [...memory, PREGNANCY_RULE] : memory;
}

/**
 * Что нельзя предлагать: id продукта -> правило. Название проверяется на обоих
 * языках: аллергия, записанная по-русски, должна работать и после переключения
 * приложения на английский.
 */
export async function avoidedFoods(
  foods: CatalogProduct[],
  locale: string,
  rules: MemoryItem[]
): Promise<Map<number, MemoryItem>> {
  const out = new Map<number, MemoryItem>();
  if (!rules.some((m) => m.kind === "avoid")) return out;
  const other = await getCatalogProductsByIds(locale === "ru" ? "en" : "ru", foods.map((f) => f.id).filter((id) => id > 0));
  for (const food of foods) {
    const twin = other.get(food.id);
    const rule = avoidedBy(rules, food) ?? (twin ? avoidedBy(rules, twin) : null);
    if (rule) out.set(food.id, rule);
  }
  return out;
}
