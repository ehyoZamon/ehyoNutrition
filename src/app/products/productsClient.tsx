"use client";

import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import Image from "next/image";
import { useTranslations, useLocale } from "next-intl";
import { useBackHandler } from "@/lib/backHandler";
import { getUserProfile, type UserProfile } from "@/lib/userProfile";

import styles from "./products.module.css";
import {
  getSlug,
  loadCatalogCategories,
  takeLoaded,
  useProductSearch,
  type CatalogProduct,
  type SearchHit,
} from "@/lib/productsIndex";
import dynamic from "next/dynamic";
import { useIdlePreload } from "@/lib/idlePreload";
import ProductMacros from "@/components/productMacros/ProductMacros";
import { useCategoryName } from "@/lib/categoryName";
import NutritionStars from "@/components/nutritionStars/NutritionStars";
import { AnalyticsEvent, track } from "@/lib/analytics";
import { CUSTOM_CATEGORY, customCategoryLabel } from "@/lib/customFoods";
import { useAddFood } from "@/components/food-diary/addFoodProvider";
import CustomFoodEditButton from "@/components/food-diary/customFoodEditButton";
import { usePageTransition } from "@/components/pageTransition/PageTransition";

/** Сколько продуктов дорисовываем за один раз при прокрутке. */
const PAGE_SIZE = 40;

// Подсказка «скачайте пакеты продуктов» под «Ничего не найдено» — только если
// в сборке задан адрес пакетов (иначе ссылка вела бы на пустой экран).
const PACKS_ENABLED = Boolean(process.env.NEXT_PUBLIC_PACKS_INDEX_URL);

// Шторка состава продукта открывается по нажатию — код грузится отдельным чанком
// (заранее, в простое после отрисовки списка, см. useIdlePreload ниже).
const loadProductDetailSheet = () => import("@/components/ProductDetailSheet/ProductDetailSheet");
const ProductDetailSheet = dynamic(() => import("@/components/ProductDetailSheet/ProductDetailSheet"), {
  ssr: false,
});

// Группировка по категориям (порядок групп — по первому появлению в выдаче).
// Передаётся в useProductSearch как arrange: данные догружаются ровно в том
// порядке, в котором строки показываются. Функция модуля — стабильная ссылка.
function groupByCategory(hits: SearchHit[]): SearchHit[] {
  const map = new Map<string, SearchHit[]>();
  for (const hit of hits) {
    let arr = map.get(hit.category);
    if (!arr) {
      arr = [];
      map.set(hit.category, arr);
    }
    arr.push(hit);
  }
  return Array.from(map.values()).flat();
}

// memo: при подгрузке следующей порции перерисовываются только новые строки,
// а не весь список.
const ProductRow = memo(function ProductRow({
  product,
  caloriesLabel,
  editLabel,
  onOpen,
  onEdit,
}: {
  product: CatalogProduct & { source?: string };
  caloriesLabel: string;
  editLabel: string;
  onOpen: (slug: string) => void;
  onEdit: (productId: number) => void;
}) {
  const slug = getSlug(product.link);
  const open = () => onOpen(slug);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open();
    }
  };

  const details = (
      <div
        className={styles["product-details"]}
        role="button"
        tabIndex={0}
        onClick={open}
        onKeyDown={onKeyDown}
      >
        <div className={styles["product-name"]}>{product.name}</div>
        {product.category !== CUSTOM_CATEGORY && <NutritionStars stars={product.nutritionStars}/>}
        <div className={styles["product-calories"]}>
          <div className={styles["calories-label"]}>{caloriesLabel}: {product.calories}</div>
          <ProductMacros slug={slug} />
        </div>
        {product.source && <div className={styles["product-source"]}>{product.source}</div>}
      </div>
  );

  // У своих блюд справа от описания — кнопка редактирования (удаление внутри экрана редактирования)
  return (
    <div className={styles["product"]}>
      {details}
      {product.category === CUSTOM_CATEGORY && (
        <CustomFoodEditButton
          className={styles["product-edit-btn"]}
          label={editLabel}
          onClick={() => onEdit(product.id)}
        />
      )}
    </div>
  );
});

const ProductsClient = () => {
  const t = useTranslations("Products");
  const catalogCategoryName = useCategoryName();
  const locale = useLocale();
  const { editCustomFood } = useAddFood();
  const { navigate } = usePageTransition();
  const tPacks = useTranslations("ProductPacks");
  const editLabel = t.has("edit") ? t("edit") : locale === "ru" ? "Изменить" : "Edit";
  // Свои блюда идут в поиске как отдельная "категория" (см. lib/productsIndex.ts)
  const categoryName = useCallback(
    (category: string) =>
      category === CUSTOM_CATEGORY ? customCategoryLabel(locale) : catalogCategoryName(category),
    [catalogCategoryName, locale]
  );
  useIdlePreload([loadProductDetailSheet]);

  const [search, setSearch] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  // категория, выбранная в горизонтальном меню под поиском (null = «Все»)
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);

  // slug of the product whose detail sheet is currently open, if any
  const [openedSlug, setOpenedSlug] = useState<string | null>(null);

  // профиль (возраст/пол) — для персонального %DV в шторке продукта
  const [profile, setProfile] = useState<UserProfile | null>(null);
  useEffect(() => {
    getUserProfile()
      .then(setProfile)
      .catch((e) => console.error("Не удалось загрузить профиль:", e));
  }, []);

  const contentRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  // useDeferredValue: ввод в поле остаётся отзывчивым, поиск идёт с низким приоритетом
  const deferredSearch = useDeferredValue(search);

  // Категории каталога (по убыванию числа продуктов) — один лёгкий SQL-запрос
  const [catalogCategories, setCatalogCategories] = useState<string[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    loadCatalogCategories()
      .then((list) => {
        if (!cancelled) setCatalogCategories(list);
      })
      .catch((e) => console.error("Не удалось загрузить категории:", e));
    return () => {
      cancelled = true;
    };
  }, []);

  // Выбранная категория (проверяется по списку ниже, после загрузки своих блюд)
  const requestedCategories = useMemo(
    () => (selectedCategory ? [selectedCategory] : null),
    [selectedCategory]
  );

  // Поиск в SQLite; полные данные грузятся только для видимых visibleCount строк
  const { hits, products, customFoods } = useProductSearch({
    locale,
    query: deferredSearch,
    categories: requestedCategories,
    visibleCount,
    arrange: groupByCategory,
  });

  // Меню: "Моя еда" (если есть свои блюда) — первым чипом, затем категории каталога
  const categoryOptions = useMemo(() => {
    if (!catalogCategories) return [];
    return customFoods.length > 0 ? [CUSTOM_CATEGORY, ...catalogCategories] : catalogCategories;
  }, [catalogCategories, customFoods.length]);

  // Выбранная категория действительна, только если она есть в текущем списке
  const activeChip =
    selectedCategory && categoryOptions.includes(selectedCategory) ? selectedCategory : null;

  // повторный клик по активной категории сбрасывает выбор
  const handleChipClick = useCallback((category: string | null, el: HTMLElement) => {
    track(AnalyticsEvent.CategoryChipSelect, { category: category ?? "all" });
    setSelectedCategory((prev) => (category === prev ? null : category));
    el.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  }, []);

  // Выбрали категорию, которой нет в меню (например, "Моя еда" после удаления
  // всех блюд) — показываем все продукты, как раньше
  const effectiveHits = activeChip || !selectedCategory ? hits : null;
  useEffect(() => {
    // hits !== null — свои блюда уже загружены, список чипов окончательный
    if (selectedCategory && catalogCategories && hits && !activeChip) setSelectedCategory(null);
  }, [selectedCategory, catalogCategories, hits, activeChip]);

  // Попадания уже сгруппированы по категориям (arrange: groupByCategory выше)
  const groupedHits = effectiveHits;

  const total = groupedHits?.length ?? 0;

  // Показываем первые visibleCount продуктов (по порядку групп), у которых уже есть
  // данные; заголовок категории выводится один раз, следующая порция продолжает ту же группу.
  const visibleGroups = useMemo(() => {
    if (!groupedHits) return [];
    const out: [string, CatalogProduct[]][] = [];
    for (const product of takeLoaded(groupedHits, products, visibleCount)) {
      const last = out[out.length - 1];
      if (last && last[0] === product.category) last[1].push(product);
      else out.push([product.category, [product]]);
    }
    return out;
  }, [groupedHits, products, visibleCount]);

  const shown = useMemo(() => visibleGroups.reduce((sum, [, items]) => sum + items.length, 0), [visibleGroups]);
  // следующую порцию просим, только когда текущая уже дорисована
  const hasMore = shown === Math.min(visibleCount, total) && visibleCount < total;

  // Аналитика поиска: шлём после паузы в наборе, один раз на запрос.
  // Текст запроса не отправляем — только длину и число найденных продуктов.
  const lastTrackedSearch = useRef("");
  useEffect(() => {
    const q = deferredSearch.trim();
    if (!groupedHits || q.length < 2 || q === lastTrackedSearch.current) return;
    const id = setTimeout(() => {
      lastTrackedSearch.current = q;
      track(AnalyticsEvent.SearchProducts, {
        query_length: q.length,
        results_count: total,
        has_results: total > 0,
      });
    }, 800);
    return () => clearTimeout(id);
  }, [deferredSearch, groupedHits, total]);

  // Новый запрос / категория / язык -> снова первая порция и прокрутка наверх
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
    contentRef.current?.scrollTo({ top: 0 });
  }, [deferredSearch, activeChip, locale]);

  // Lazy loading: когда маркер в конце списка подходит к экрану — показываем следующую порцию
  useEffect(() => {
    const root = contentRef.current;
    const el = sentinelRef.current;
    if (!root || !el) return;

    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setVisibleCount((c) => c + PAGE_SIZE);
      },
      { root, rootMargin: "1200px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, visibleCount]);

  // "Назад" закрывает шторку с составом продукта
  useBackHandler(() => { setOpenedSlug(null); return true; }, openedSlug !== null);

  const handleOpen = useCallback((slug: string) => {
    setOpenedSlug(slug);
    track(AnalyticsEvent.ProductSheetOpen, { slug });
  }, []);

  const openedProduct = useMemo(() => {
    if (!openedSlug) return undefined;
    for (const p of products.values()) if (getSlug(p.link) === openedSlug) return p;
    return undefined;
  }, [openedSlug, products]);
  const caloriesLabel = t("calories");

  return (
    <div className={styles["main-layout"]}>
      {/* 🔍 Поиск */}
      <div className={styles["search-container"]}>
        <div className={styles["search-bar"]}>
          <Image src="/search.svg" alt="search-icon" width={16} height={16} className={styles["search-icon"]} />
          <input
            type="text"
            placeholder={t("searchPlaceholder")}
            className={styles["search-input"]}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {/* 🏷️ Меню категорий */}
        {categoryOptions.length > 1 && (
          <div className={styles["organs-scroll"]}>
            <button
              type="button"
              aria-pressed={activeChip === null}
              className={`${styles["organ-chip"]} ${activeChip === null ? styles["organ-chip-active"] : ""}`}
              onClick={(e) => handleChipClick(null, e.currentTarget)}
            >
              <span className={styles["organ-label"]}>{t("all")}</span>
            </button>
            {categoryOptions.map((category) => (
              <button
                key={category}
                type="button"
                aria-pressed={activeChip === category}
                className={`${styles["organ-chip"]} ${activeChip === category ? styles["organ-chip-active"] : ""}`}
                onClick={(e) => handleChipClick(category, e.currentTarget)}
              >
                <span className={styles["organ-label"]}>{categoryName(category)}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 📦 Контент */}
      <div className={styles["content-container"]} ref={contentRef}>
        <div className={styles["content"]}>
          {!groupedHits || (total > 0 && shown === 0) ? null : visibleGroups.length > 0 ? (
            <>
              {visibleGroups.map(([category, items]) => (
                <div key={category} className={styles["category-group"]}>
                  <h3 className={styles["category-title"]}>{categoryName(category)}</h3>

                  {items.map((product) => (
                    <ProductRow
                      key={product.id}
                      product={product}
                      caloriesLabel={caloriesLabel}
                      editLabel={editLabel}
                      onOpen={handleOpen}
                      onEdit={editCustomFood}
                    />
                  ))}
                </div>
              ))}
              {hasMore && <div ref={sentinelRef} className={styles["sentinel"]} />}
            </>
          ) : (
            <div className={styles["empty-state"]}>
              <Image src="/nothing-found.svg" alt="nothing-found" width={40} height={40} />
              {t("nothingFound")}
              {PACKS_ENABLED && (
                <p className={styles["packs-hint"]}>
                  {tPacks.rich("nothingFoundHint", {
                    link: (chunks) => (
                      <button
                        type="button"
                        className={styles["packs-link"]}
                        onClick={() => navigate("/settings#packs", "right")}
                      >
                        {chunks}
                      </button>
                    ),
                  })}
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      
      {/* 🧾 Вкладка с составом продукта */}
      {openedProduct && (
        <ProductDetailSheet
          slug={getSlug(openedProduct.link)}
          productId={openedProduct.id}
          userProfile={profile}
          basicInfo={{ name: openedProduct.name, image: openedProduct.image }}
          fullInfoHref={openedProduct.link}
          onClose={() => setOpenedSlug(null)}
        />
      )}
    </div>
  );
};

export default ProductsClient;