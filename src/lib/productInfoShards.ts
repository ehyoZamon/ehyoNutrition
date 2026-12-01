// lib/productInfoShards.ts
//
// Текстовые карточки продуктов («О продукте», факты, польза…). Раньше читались из
// шардов public/data/<locale>/productInfo-packed/<N>.json, теперь — из таблицы
// product_info справочной базы каталога (lib/catalog). Имя файла и API оставлены
// прежними, чтобы не трогать места вызова.
import type { ProductInfoData } from "@/components/product-info/productInfoModule";
import { queryProductInfo } from "@/lib/catalog/catalogQueries";
import { onCatalogChanged } from "@/lib/catalog/catalogEvents";

type Locale = "en" | "ru";

// Кэш промисов: параллельные запросы одной карточки делят один запрос к базе.
const cache = new Map<string, Promise<ProductInfoData>>();
onCatalogChanged(() => cache.clear()); // импортировали/удалили пакет продуктов

/** Данные продукта. Бросает ошибку, если продукта нет. */
export const loadProductInfo = (loc: Locale, slug: string): Promise<ProductInfoData> => {
  const key = `${loc}/${slug}`;
  let p = cache.get(key);
  if (!p) {
    p = queryProductInfo(loc, slug).then((data) => {
      if (!data) throw new Error(`productInfo not found: ${loc}/${slug}`);
      return data;
    });
    p.catch(() => cache.delete(key)); // ошибку не кэшируем
    cache.set(key, p);
  }
  return p;
};
