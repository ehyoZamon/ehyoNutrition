// lib/catalog/packImport.ts
//
// Импорт пакета продуктов в базу каталога: превращает пакет в набор SQL-команд
// и выполняет их одной транзакцией — либо пакет попадает в базу целиком, либо
// не попадает вовсе.
//
// Что делает с таблицами (схема — scripts/build-catalog-db.mjs):
//   products, product_names        — upsert по id; новые продукты — в конец каталога
//   product_details + nutrient_defs
//     + product_nutrients          — деталь заменяется целиком (старые нутриенты удаляются)
//   product_info                   — upsert по (slug, locale)
//   meta.packs                     — список применённых пакетов "id@version"
//
// Один и тот же пакет можно импортировать повторно — результат тот же (идемпотентно).
// Продукт с тем же id, но другим slug (или наоборот) — конфликт: пакет отклоняется,
// иначе записи дневника (они хранят product_id) начали бы указывать на другой продукт.

import { APP_LOCALES, PackError, type PackProduct, type ProductPack } from "./packFormat";

export type Statement = { statement: string; values: unknown[] };

/** Минимум, который нужен импорту от базы (реализация — в catalogDb.ts, в тестах — node:sqlite). */
export type CatalogWriter = {
  query<T>(sql: string, values?: unknown[]): Promise<T[]>;
  runInTransaction(statements: Statement[]): Promise<void>;
};

export type ImportResult = {
  /** id продуктов, которых в каталоге до импорта не было */
  addedIds: number[];
  updated: number;
  details: number;
  infos: number;
};

// --- те же правила, что в scripts/build-catalog-db.mjs ---
const normalize = (s: string) => s.toLowerCase().replace(/ё/g, "е");
const DETAIL_KEYS = new Set(["slug", "name", "category", "macroTitle", "macroNutrients", "microTitle", "microNutrients"]);
const NUTRIENT_KEYS = new Set(["id", "name", "slug", "amount"]);

function pickExtra(obj: Record<string, unknown>, known: Set<string>): Record<string, unknown> | null {
  let extra: Record<string, unknown> | null = null;
  for (const k of Object.keys(obj)) {
    if (!known.has(k)) (extra ??= {})[k] = obj[k];
  }
  return extra;
}

function parseAmount(amount: unknown): { value: number | null; unit: string | null } {
  const m = String(amount ?? "").trim().replace(",", ".").match(/^(-?\d+(?:\.\d+)?)\s*(.*)$/);
  return m ? { value: Number(m[1]), unit: m[2].trim() || null } : { value: null, unit: null };
}

const nn = (v: unknown) => (v === undefined ? null : v);
const st = (statement: string, ...values: unknown[]): Statement => ({ statement, values: values.map(nn) });

async function queryIn<T>(w: CatalogWriter, sql: string, list: readonly unknown[], chunk = 500): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < list.length; i += chunk) {
    const part = list.slice(i, i + chunk);
    out.push(...(await w.query<T>(sql.replace("{in}", part.map(() => "?").join(", ")), part)));
  }
  return out;
}

/** Проверяет пакет против текущего каталога: конфликты id/slug. */
async function checkConflicts(w: CatalogWriter, products: PackProduct[]): Promise<Set<number>> {
  const ids = products.map((p) => p.id);
  const slugs = products.map((p) => p.slug);
  const rows = [
    ...(await queryIn<{ id: number; slug: string }>(w, `SELECT id, slug FROM products WHERE id IN ({in})`, ids)),
    ...(await queryIn<{ id: number; slug: string }>(w, `SELECT id, slug FROM products WHERE slug IN ({in})`, slugs)),
  ];
  const byId = new Map(products.map((p) => [p.id, p]));
  const bySlug = new Map(products.map((p) => [p.slug, p]));
  const existing = new Set<number>();
  const problems: string[] = [];

  for (const r of rows) {
    const sameId = byId.get(r.id);
    if (sameId && sameId.slug !== r.slug) {
      problems.push(`id ${r.id}: в каталоге "${r.slug}", в пакете "${sameId.slug}"`);
    }
    const sameSlug = bySlug.get(r.slug);
    if (sameSlug && sameSlug.id !== r.id) {
      problems.push(`"${r.slug}": в каталоге id ${r.id}, в пакете id ${sameSlug.id}`);
    }
    if (sameId && sameId.slug === r.slug) existing.add(r.id);
  }
  if (problems.length > 0) {
    const list = Array.from(new Set(problems));
    throw new PackError(
      "conflict",
      `Пакет конфликтует с каталогом (${list.length}): ${list.slice(0, 3).join("; ")}${list.length > 3 ? "…" : ""}`
    );
  }
  return existing;
}

/** SQL-команды импорта (без выполнения) — вынесено отдельно для тестов. */
export function buildImportStatements(pack: ProductPack, appliedPacks: readonly string[]): Statement[] {
  const out: Statement[] = [];

  // 1. Продукты и названия
  for (const p of pack.products) {
    out.push(
      st(
        `INSERT INTO products (id, slug, sort_order, category, calories, image, source, nutrition_percentile, nutrition_stars)
         VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM products), ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           category = excluded.category, calories = excluded.calories, image = excluded.image,
           source = excluded.source, nutrition_percentile = excluded.nutrition_percentile,
           nutrition_stars = excluded.nutrition_stars`,
        p.id, p.slug, p.category, p.calories, p.image, p.source, p.nutritionPercentile, p.nutritionStars
      )
    );
    // название — на каждом языке приложения (нет перевода — английское) и на доп. языках пакета
    const locales = new Set<string>([...APP_LOCALES, ...Object.keys(p.names)]);
    for (const loc of locales) {
      const name = p.names[loc] ?? p.names.en;
      out.push(
        st(`INSERT OR REPLACE INTO product_names (product_id, locale, name, name_search) VALUES (?, ?, ?, ?)`,
          p.id, loc, name, normalize(name))
      );
    }
  }

  // 2. Справочник нутриентов: недостающие записи (id, slug, name)
  type Def = { id: unknown; slug: string; name: string };
  const defs = new Map<string, Def>();
  for (const d of Object.values(pack.productDetails)) {
    for (const n of [...d.macroNutrients, ...d.microNutrients]) {
      const def = { id: n.id ?? null, slug: n.slug ?? "", name: n.name ?? "" };
      defs.set(JSON.stringify([def.id, def.slug, def.name]), def);
    }
  }
  for (const d of defs.values()) {
    out.push(
      st(`INSERT INTO nutrient_defs (nutrient_id, slug, name)
          SELECT ?, ?, ? WHERE NOT EXISTS (
            SELECT 1 FROM nutrient_defs WHERE nutrient_id IS ? AND slug = ? AND name = ?)`,
        d.id, d.slug, d.name, d.id, d.slug, d.name)
    );
  }

  // 3. Детали: шапка (upsert) + нутриенты заново
  for (const [slug, d] of Object.entries(pack.productDetails)) {
    let extra = pickExtra(d as unknown as Record<string, unknown>, DETAIL_KEYS);
    if (d.slug !== undefined && d.slug !== slug) extra = { ...(extra ?? {}), slug: d.slug };

    out.push(st(`DELETE FROM product_nutrients WHERE detail_id IN (SELECT id FROM product_details WHERE slug = ?)`, slug));
    out.push(
      st(`INSERT INTO product_details (slug, name, category, macro_title, micro_title, extra)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(slug) DO UPDATE SET
            name = excluded.name, category = excluded.category, macro_title = excluded.macro_title,
            micro_title = excluded.micro_title, extra = excluded.extra`,
        slug, d.name ?? "", d.category ?? "", d.macroTitle ?? "", d.microTitle ?? "", extra ? JSON.stringify(extra) : null)
    );
    [d.macroNutrients, d.microNutrients].forEach((list, section) => {
      list.forEach((n, position) => {
        const { value, unit } = parseAmount(n.amount);
        const nExtra = pickExtra(n as unknown as Record<string, unknown>, NUTRIENT_KEYS);
        out.push(
          st(`INSERT INTO product_nutrients (detail_id, section, position, nutrient, amount, value, unit, extra)
              VALUES ((SELECT id FROM product_details WHERE slug = ?), ?, ?,
                      (SELECT id FROM nutrient_defs WHERE nutrient_id IS ? AND slug = ? AND name = ? ORDER BY id LIMIT 1),
                      ?, ?, ?, ?)`,
            slug, section, position, n.id ?? null, n.slug ?? "", n.name ?? "",
            n.amount ?? "", value, unit, nExtra ? JSON.stringify(nExtra) : null)
        );
      });
    });
  }

  // 4. Карточки
  for (const [loc, map] of Object.entries(pack.productInfo)) {
    for (const [slug, doc] of Object.entries(map)) {
      out.push(
        st(`INSERT INTO product_info (slug, locale, data) VALUES (?, ?, ?)
            ON CONFLICT(slug, locale) DO UPDATE SET data = excluded.data`,
          slug, loc, JSON.stringify(doc))
      );
    }
  }

  // 5. Отметка, что пакет применён (в той же транзакции)
  const tag = `${pack.id}@${pack.version}`;
  const applied = [...appliedPacks.filter((t) => !t.startsWith(`${pack.id}@`)), tag];
  out.push(st(`INSERT OR REPLACE INTO meta (key, value) VALUES ('packs', ?)`, JSON.stringify(applied)));

  return out;
}

/** Список применённых к базе пакетов ("id@version") из meta. */
export async function readAppliedPacks(w: CatalogWriter): Promise<string[]> {
  const rows = await w.query<{ value: string }>(`SELECT value FROM meta WHERE key = 'packs'`);
  try {
    const list = rows[0] ? (JSON.parse(rows[0].value) as unknown) : [];
    return Array.isArray(list) ? list.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

/** Импортирует пакет в каталог одной транзакцией. */
export async function importPackIntoCatalog(w: CatalogWriter, pack: ProductPack): Promise<ImportResult> {
  const existing = await checkConflicts(w, pack.products);
  const applied = await readAppliedPacks(w);
  await w.runInTransaction(buildImportStatements(pack, applied));

  return {
    addedIds: pack.products.filter((p) => !existing.has(p.id)).map((p) => p.id),
    updated: existing.size,
    details: Object.keys(pack.productDetails).length,
    infos: Object.values(pack.productInfo).reduce((n, m) => n + Object.keys(m).length, 0),
  };
}
