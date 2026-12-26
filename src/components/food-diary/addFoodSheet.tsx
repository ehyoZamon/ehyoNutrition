// components/food-diary/AddFoodSheet.tsx
"use client";

import {
  memo,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import styles from "./addFoodSheet.module.css";
import ProductMacros from "@/components/productMacros/ProductMacros";
import {
  getSlug,
  prefetchProductSearch,
  takeLoaded,
  useProductSearch,
  type CatalogProduct,
} from "@/lib/productsIndex";
import { getRecentSlugs } from "@/lib/recentProducts";
import NutritionStars from "@/components/nutritionStars/NutritionStars";
import { CUSTOM_CATEGORY } from "@/lib/customFoods";
import CustomFoodEditButton from "./customFoodEditButton";

// `source` — откуда взяты данные о продукте (например "USDA"); у части
// продуктов поля нет.
export type DiaryProduct = CatalogProduct & { source?: string };

type AddFoodSheetProps = {
  open: boolean;
  onClose: () => void;
  onSelectProduct: (product: DiaryProduct) => void;
  /** Если передан — рядом с Close появляется кнопка "Create Food". */
  onCreateFood?: () => void;
  /** Заголовок над поиском (например, "Select ingredient"). */
  title?: string;
  /** Подпись нижней кнопки вместо «Закрыть» («Готово · 3» при сборе плана). */
  closeLabel?: string;
  /** Свой z-index, когда список открывается поверх другой шторки. */
  zIndex?: number;
  /** Не показывать блюда пользователя (нужно при выборе ингредиентов). */
  hideCustom?: boolean;
  /** Если передан — у своих блюд рядом с "+" появляется кнопка редактирования. */
  onEditCustom?: (product: DiaryProduct) => void;
  /**
   * Под «Ничего не найдено» показать ссылку на пакеты продуктов. Не включать там,
   * где уход в настройки потеряет несохранённое (выбор ингредиентов блюда).
   */
  showPacksHint?: boolean;
  /** Если передан — в строке поиска есть микрофон: запись еды голосом. */
  onVoice?: () => void;
};

const CreateFoodIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.6" />
    <path d="M12 7v10M7 12h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

/** Сколько продуктов дорисовываем за один раз при прокрутке. */
const PAGE_SIZE = 40;

// Подсказка «скачайте пакеты продуктов» под «Ничего не найдено» — только если
// в сборке задан адрес пакетов (иначе ссылка вела бы на пустой экран).
const PACKS_ENABLED = Boolean(process.env.NEXT_PUBLIC_PACKS_INDEX_URL);

// ---------------------------------------------------------------------------
// Строка списка (memo: при подгрузке следующей порции уже показанные не перерисовываются)
// ---------------------------------------------------------------------------
const ProductRow = memo(function ProductRow({
  product,
  caloriesLabel,
  editLabel,
  onSelect,
  onEdit,
}: {
  product: DiaryProduct;
  caloriesLabel: string;
  editLabel: string;
  onSelect: (product: DiaryProduct) => void;
  onEdit?: (product: DiaryProduct) => void;
}) {
  return (
    <div className={styles["item"]}>
      <div className={styles["item-details"]}>
        <div className={styles["item-name"]}>{product.name} </div>
        {product.category !== CUSTOM_CATEGORY && <NutritionStars stars={product.nutritionStars} />}
        <div className={styles["item-calories"]}>
          <div className={styles["calories-label"]}>
            {caloriesLabel}: <span className={styles["calories-value"]}>{product.calories}</span>
          </div>
          <ProductMacros slug={getSlug(product.link)} />
        </div>
        {product.source && <div className={styles["item-source"]}>{product.source}</div>}
      </div>

      {onEdit && product.category === CUSTOM_CATEGORY && (
        <CustomFoodEditButton label={editLabel} onClick={() => onEdit(product)} />
      )}

      <button
        type="button"
        className={styles["add-btn"]}
        aria-label={`Add ${product.name}`}
        onClick={() => onSelect(product)}
      >
        +
      </button>
    </div>
  );
});

// ---------------------------------------------------------------------------
// Компонент
// ---------------------------------------------------------------------------
const AddFoodSheet = ({
  open,
  onClose,
  onSelectProduct,
  onCreateFood,
  title,
  closeLabel,
  zIndex,
  hideCustom = false,
  onEditCustom,
  showPacksHint = false,
  onVoice,
}: AddFoodSheetProps) => {
  const locale = useLocale();
  const t = useTranslations("FoodDiary");
  const tPacks = useTranslations("ProductPacks");
  const router = useRouter();
  const pathname = usePathname();

  // Шторка закрывается, затем — экран «Настройки → Пакеты продуктов».
  // Шторка живёт в layout вне PageTransitionProvider, поэтому router.push.
  const openPacks = () => {
    onClose();
    if (pathname.replace(/\/$/, "") === "/settings") {
      window.location.hash = "packs"; // уже в настройках: экран переключается по hashchange
    } else {
      router.push("/settings#packs");
    }
  };
  // ключ "calories" в FoodDiary необязателен: без него остаётся "Calories"
  const caloriesLabel = t.has("calories") ? t("calories") : "Calories";
  const editLabel = t.has("edit") ? t("edit") : locale === "ru" ? "Изменить" : "Edit";
  // ключ "createFood" тоже необязателен
  const createLabel = t.has("createFood")
    ? t("createFood")
    : locale === "ru"
      ? "Cоздать"
      : "Create Food";

  const [search, setSearch] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [recentSlugs, setRecentSlugs] = useState<string[]>([]);

  useEffect(() => {
    if (open) setRecentSlugs(getRecentSlugs());
  }, [open]);

  const listRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  // Прогрев в фоне через 1.5 с после старта приложения: первая страница списка
  // попадает в кеш, и первое открытие шторки получается мгновенным.
  useEffect(() => {
    if (open) return;
    const id = setTimeout(() => {
      prefetchProductSearch(locale, PAGE_SIZE).catch((e) =>
        console.error("Не удалось предзагрузить продукты:", e)
      );
    }, 1500);
    return () => clearTimeout(id);
  }, [locale, open]);

  // Сбрасываем поиск при закрытии, чтобы не тащить старый запрос в следующее открытие
  useEffect(() => {
    if (!open) {
      setSearch("");
      setVisibleCount(PAGE_SIZE);
    }
  }, [open]);

  // useDeferredValue: ввод в поле остаётся отзывчивым, поиск идёт с низким приоритетом
  const deferredSearch = useDeferredValue(search);

  // Поиск в SQLite: недавние — наверх (только при пустом запросе); при выборе
  // ингредиентов свои блюда прячем (блюдо внутри блюда не поддерживается).
  // Полные данные грузятся только для видимых visibleCount строк.
  const { hits, products } = useProductSearch({
    locale,
    query: deferredSearch,
    includeCustom: !hideCustom,
    pinnedSlugs: recentSlugs,
    visibleCount,
    enabled: open,
    withCategory: false, // список здесь не группируется по категориям
  });
  const ready = hits !== null;
  const total = hits?.length ?? 0;

  // Новый запрос -> снова первая порция и прокрутка наверх
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
    listRef.current?.scrollTo({ top: 0 });
  }, [deferredSearch]);

  const visibleProducts = useMemo(
    () => (hits ? (takeLoaded(hits, products, visibleCount) as DiaryProduct[]) : []),
    [hits, products, visibleCount]
  );
  // следующую порцию просим, только когда текущая уже дорисована
  const hasMore = visibleProducts.length === Math.min(visibleCount, total) && visibleCount < total;

  // Lazy loading: когда маркер в конце списка подходит к экрану — показываем следующую порцию
  useEffect(() => {
    const root = listRef.current;
    const el = sentinelRef.current;
    if (!open || !root || !el) return;

    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setVisibleCount((c) => c + PAGE_SIZE);
      },
      { root, rootMargin: "1200px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [open, hasMore, visibleCount]);

  if (!open) return null;

  return (
    <div
      className={styles["overlay"]}
      style={zIndex ? { zIndex } : undefined}
      onClick={onClose}
    >
      <div
        className={`${styles["sheet"]} ${title ? styles["has-title"] : ""}`}
        onClick={(e) => e.stopPropagation()}
      >
        {title && <div className={styles["title"]}>{title}</div>}

        <div className={styles["search-container"]}>
          <Image
            src="/search.svg"
            alt="search-icon"
            width={16}
            height={16}
            className={styles["search-icon"]}
          />
          <input
            type="text"
            placeholder={t("searchPlaceholder")}
            className={styles["search-input"]}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {onVoice && (
            <button type="button" className={styles["voice-btn"]} onClick={onVoice} aria-label={t("voiceTitle")}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
                <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </button>
          )}
        </div>

        <div className={styles["list"]} ref={listRef}>
          {!ready || (total > 0 && visibleProducts.length === 0) ? (
            <div className={styles["loader"]}>
              <div className={styles["spinner"]} />
            </div>
          ) : total > 0 ? (
            <>
              {visibleProducts.map((product) => (
                <ProductRow
                  key={product.id}
                  product={product}
                  caloriesLabel={caloriesLabel}
                  editLabel={editLabel}
                  onSelect={onSelectProduct}
                  onEdit={onEditCustom}
                />
              ))}
              {hasMore && <div ref={sentinelRef} className={styles["sentinel"]} />}
            </>
          ) : (
            <div className={styles["empty-state"]}>
              <Image src="/nothing-found.svg" alt="nothing-found" width={48} height={48} />
              {t("nothingFound")}
              {showPacksHint && PACKS_ENABLED && (
                <p className={styles["packs-hint"]}>
                  {tPacks.rich("nothingFoundHint", {
                    link: (chunks) => (
                      <button type="button" className={styles["packs-link"]} onClick={openPacks}>
                        {chunks}
                      </button>
                    ),
                  })}
                </p>
              )}
            </div>
          )}
        </div>

        <div className={styles["actions"]}>
          <button
            type="button"
            className={closeLabel ? styles["create-btn"] : styles["close-btn"]}
            onClick={onClose}
          >
            {closeLabel ?? t("closeBtn")}
          </button>
          {onCreateFood && (
            <button type="button" className={styles["create-btn"]} onClick={onCreateFood}>
              {createLabel}
              <CreateFoodIcon />
            </button>
          )}
        </div>
        <div className={styles["bottom-shade"]}></div>
      </div>
    </div>
  );
};

export default AddFoodSheet;