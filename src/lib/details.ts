// lib/details.ts
// Статьи о витаминах/минералах — из справочной базы каталога (таблица vitamin_details).
// Раньше это был статический import vitaminDetails.json (~900 КБ на обе локали,
// которые целиком встраивались в страницу /vitamins/vitaminInfo).
import type { VitaminDetail } from "@/types/details";
import { queryVitaminDetail, queryVitamins, type VitaminItem } from "@/lib/catalog/catalogQueries";

export type { VitaminItem };

const detailCache = new Map<string, Promise<VitaminDetail | null>>();

/** Статья о витамине; если перевода на locale нет — английская. */
export function getVitaminDetail(slug: string, locale: string = "en"): Promise<VitaminDetail | null> {
  const key = `${locale === "ru" ? "ru" : "en"}/${slug}`;
  let p = detailCache.get(key);
  if (!p) {
    p = queryVitaminDetail(locale, slug);
    p.catch(() => detailCache.delete(key));
    detailCache.set(key, p);
  }
  return p;
}

const listCache = new Map<string, Promise<VitaminItem[]>>();

/** Список витаминов/минералов для экрана /vitamins (бывш. vitamins.json). */
export function loadVitamins(locale: string): Promise<VitaminItem[]> {
  const key = locale === "ru" ? "ru" : "en";
  let p = listCache.get(key);
  if (!p) {
    p = queryVitamins(key);
    p.catch(() => listCache.delete(key));
    listCache.set(key, p);
  }
  return p;
}
