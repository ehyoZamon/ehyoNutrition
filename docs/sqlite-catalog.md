# Справочные данные в SQLite (catalogSQLite.db)

## Что изменилось

Справочные JSON-файлы, которые приложение читало во время работы, собраны в одну
SQLite-базу **`catalog`**. Пользовательские данные (дневник, вода, свои блюда) остались
в `app_db` — базы разделены, поэтому бэкап (`exportToJson` по `app_db`) не вырос.

| Было (JSON) | Стало (таблица) | Кто читает |
|---|---|---|
| `src/data/{en,ru}/products.json` | `products` + `product_names` | `lib/productsIndex.ts` |
| `public/data/en/productDetails/<slug>.json` | `product_details` + `nutrient_defs` + `product_nutrients` | `lib/productDetail.ts` |
| `public/data/{en,ru}/productInfo(-packed)` | `product_info` | `lib/productInfoShards.ts` |
| `public/data/topProducts.json` | `top_products` | `lib/dailyValue.ts` |
| `src/data/{en,ru}/vitamins.json` | `vitamins` | `lib/details.ts` → `loadVitamins` |
| `src/data/{en,ru}/vitaminDetails.json` | `vitamin_details` | `lib/details.ts` → `getVitaminDetail` |
| `src/data/en/vitaminDRI.json` | `vitamin_dri` | `lib/nutritionDRI.ts` → `loadVitaminDRI` |

Публичные функции (`loadProductsIndex`, `loadProductDetail(s)`, `loadProductInfo`,
`loadVitaminDRI`, `getTopProductsForNutrient`) сохранили сигнатуры и возвращают
объекты той же формы, что и JSON (проверено сравнением на всех записях).
Асинхронными стали только `getVitaminDetail` (раньше читалась при сборке страницы)
и список витаминов.

Остались JSON: `messages/*.json` (переводы интерфейса), `src/data/categories.json`,
`src/data/organs.ts` — маленькие и нужны синхронно.

## Где выигрыш

* `foodDiaryClient` и `statisticsClient` больше не импортируют `products.json` обеих
  локалей (~4 МБ) в бандл страницы — каталог читается из базы один раз за сессию.
* Страница `/vitamins/vitaminInfo` больше не содержит все статьи на двух языках
  (~900 КБ) — читается одна статья по `?slug=`.
* Детали продуктов: вместо `fetch` на каждый продукт — один SQL-запрос на пачку
  (запросы одного тика склеиваются в `WHERE slug IN (...)`).
* Карточки и топ продуктов — без 1024 шардов и отдельного `fetch`.

## Сборка

```bash
npm run build:catalog          # собрать базу, если исходные JSON изменились
node scripts/build-catalog-db.mjs --force   # пересобрать в любом случае
```

`predev` и `prebuild` вызывают её автоматически. Скрипт пишет:

* `public/assets/databases/catalogSQLite.db` — база (в `.gitignore`, собирается из JSON);
* `public/assets/databases/databases.json` — список для `copyFromAssets` на web;
* `src/lib/catalog/catalogVersion.ts` — версия (хэш исходников + схемы). **Коммитить.**

`postbuild` удаляет `out/data`, чтобы те же данные не ушли в APK второй раз.
Обычный цикл не меняется: `npm run build` → `npx cap sync`.

## Как база попадает на устройство

`lib/catalog/catalogDb.ts` при старте (параллельно с `app_db`, пока виден splash):

1. если база `catalog` уже есть и `meta.version === CATALOG_VERSION` — открывает её;
2. иначе вызывает `copyFromAssets(true)` (копия из `public/assets/databases`) и открывает.

То есть после обновления данных и выхода новой версии приложения база сама
перекопируется при первом запуске. В базу каталога ничего не пишется.

## Изменение данных и схемы

* Поменяли JSON → `npm run build:catalog`, закоммитить `catalogVersion.ts`.
* Поменяли схему в `scripts/build-catalog-db.mjs` → увеличить `SCHEMA_VERSION`.
* Новое поле в `products.json` — скрипт остановится с ошибкой и попросит добавить его в схему
  (чтобы данные не терялись молча). Новые поля в деталях продуктов сохраняются автоматически
  в колонке `extra`.

## Ограничения и что проверить

* **Место на устройстве.** SQLite не умеет читать базу прямо из APK, поэтому база
  лежит дважды: сжатой в APK и распакованной в папке приложения. На полном наборе
  данных ожидается порядка 50–70 МБ, большую часть занимает `product_info`
  (тексты карточек на двух языках).
* **Web (`npm run dev`).** jeep-sqlite держит базу в памяти и в IndexedDB; первая загрузка
  копирует её целиком. jeep-sqlite ищет `assets/databases/databases.json` относительно
  текущего URL — при первом запуске открывайте приложение с корня (`/`).
* Поиск продуктов пока остаётся в памяти (как раньше); при необходимости его можно
  перевести на SQL по колонке `product_names.name_search` (уже нормализована: нижний
  регистр, ё → е).
* В `ru/products.json` у продукта id=186 нет поля `source` (в `en` — `USDA`);
  скрипт берёт заполненное значение и пишет предупреждение.
