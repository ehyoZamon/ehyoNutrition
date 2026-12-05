"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { format } from "date-fns";
import dynamic from "next/dynamic";
import type { DiaryProduct } from "@/components/food-diary/addFoodSheet";
import BodyPortal from "@/components/BodyPortal";
import { addDiaryEntry } from "@/lib/diary";
import { getUserProfile, UserProfile } from "@/lib/userProfile";
import { useBackHandler } from "@/lib/backHandler";
import { AnalyticsEvent, track } from "@/lib/analytics";
import { isNavigationSettling } from "@/components/pageTransition/PageTransition";

// Шторки провайдера живут в корневом layout — без ленивой загрузки их код
// (поиск, создание блюда, количество) попадал бы в стартовый бандл всего
// приложения. Компоненты всегда смонтированы (open=false -> null), поэтому чанки
// подгружаются сразу после старта, но уже не задерживают первый экран.
const AddFoodSheet = dynamic(() => import("@/components/food-diary/addFoodSheet"), { ssr: false });
const CreateFoodSheet = dynamic(() => import("@/components/food-diary/createFoodSheet"), { ssr: false });
const QuantitySheet = dynamic(() => import("@/components/food-diary/quantitySheet"), { ssr: false });

// "uncategorized" is never chosen by the user directly — it's only the
// fallback stored on an entry auto-added between 22:00–04:59 while on
// the "All" tab. It has no tab of its own but still shows up under "All".
export type MealType = "breakfast" | "lunch" | "dinner" | "snacks" | "uncategorized";
export type MealFilter = "all" | MealType;

// Time-of-day → meal, used only when a product is added while no specific
// meal tab is active (so the app has to guess which meal it belongs to):
//   05:00–10:59 breakfast · 11:00–15:59 lunch · 16:00–21:59 dinner
//   snacks is never picked by time, only by the user selecting that tab
//   22:00–04:59 (or anything outside the windows above) → uncategorized
export const resolveMealByTime = (date: Date): Exclude<MealType, "snacks"> => {
  const hour = date.getHours();
  if (hour >= 5 && hour < 11) return "breakfast";
  if (hour >= 11 && hour < 16) return "lunch";
  if (hour >= 16 && hour < 22) return "dinner";
  return "uncategorized";
};

type AddFoodContextValue = {
  /** Открывает AddFoodSheet поверх любой страницы. */
  openAddFood: () => void;
  /**
   * Страница дневника сообщает, какая вкладка приёма пищи сейчас выбрана —
   * тогда продукт уходит именно в неё. Со всех остальных страниц (и на
   * вкладке "All") приём пищи определяется по времени суток.
   */
  setPreferredMeal: (meal: MealFilter) => void;
  /**
   * Открывает модуль Create Food в режиме редактирования для своего блюда.
   * Принимает id продукта (у блюд пользователя он отрицательный: -custom_foods.id).
   */
  editCustomFood: (productId: number) => void;
  /** Увеличивается после каждой успешной записи — по нему дневник перезагружает список. */
  diaryVersion: number;
};

const AddFoodContext = createContext<AddFoodContextValue | null>(null);

export function useAddFood(): AddFoodContextValue {
  const ctx = useContext(AddFoodContext);
  if (!ctx) {
    throw new Error("useAddFood must be used inside <AddFoodProvider>");
  }
  return ctx;
}

export default function AddFoodProvider({ children }: { children: ReactNode }) {
  const [isAddSheetOpen, setIsAddSheetOpen] = useState(false);
  const [isQuantitySheetOpen, setIsQuantitySheetOpen] = useState(false);
  const [isCreateFoodOpen, setIsCreateFoodOpen] = useState(false);
  // id блюда в custom_foods, если модуль открыт на редактирование; null — создание нового
  const [editFoodId, setEditFoodId] = useState<number | null>(null);
  const [selectedProduct, setSelectedProduct] = useState<DiaryProduct | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [diaryVersion, setDiaryVersion] = useState(0);

  // ref, а не state: страница дневника пишет сюда при каждой смене вкладки,
  // и перерисовывать из-за этого весь layout не нужно.
  const preferredMealRef = useRef<MealFilter>("all");

  const setPreferredMeal = useCallback((meal: MealFilter) => {
    preferredMealRef.current = meal;
  }, []);

  const openAddFood = useCallback(() => {
    // Не открываем список, если это «хвостовой» клик во время/сразу после смены
    // страницы: страница ещё выезжает, и под пальцем может оказаться кнопка «Add».
    if (isNavigationSettling()) return;

    track(AnalyticsEvent.AddFoodOpen);
    // Профиль (вес, рост, пол) мог измениться в настройках, пока провайдер
    // жил в layout — перечитываем при каждом открытии.
    getUserProfile()
      .then(setProfile)
      .catch((e) => console.error("Не удалось загрузить профиль:", e));
    setIsAddSheetOpen(true);
  }, []);

  // Список продуктов НЕ закрываем: он остаётся смонтированным под окном
  // количества (z-index 1000 против 1100), поэтому после «Отмены» пользователь
  // возвращается к нему с тем же поиском и позицией прокрутки.
  const handleSelectProduct = useCallback((product: DiaryProduct) => {
    setSelectedProduct(product);
    setIsQuantitySheetOpen(true);
  }, []);

  const handleQuantityAdd = useCallback(
    async (
      product: DiaryProduct,
      _amountLabel: string,
      grams: number,
      status: "consumed" | "planned" = "consumed"
    ) => {
      const dateStr = format(new Date(), "yyyy-MM-dd"); // всегда текущий день
      const preferred = preferredMealRef.current;
      const meal: MealType =
        preferred === "all" ? resolveMealByTime(new Date()) : preferred;

      try {
        await addDiaryEntry(product.id, grams, dateStr, meal, status);
        track(AnalyticsEvent.FoodAdded, { meal_type: meal, entry_status: status });
        setDiaryVersion((v) => v + 1);
        // Запись успешно сохранена («Добавить» или «В план») — закрываем и список.
        // При ошибке список остаётся открытым, чтобы можно было повторить.
        setIsAddSheetOpen(false);
      } catch (e) {
        console.error("Не удалось добавить запись:", e);
      } finally {
        setIsQuantitySheetOpen(false);
        setSelectedProduct(null);
      }
    },
    []
  );

  // «Отмена»: закрывается только окно количества, список остаётся.
  const handleQuantityClose = useCallback(() => {
    setIsQuantitySheetOpen(false);
    setSelectedProduct(null);
  }, []);

  const handleCreateFoodOpen = useCallback(() => {
    setEditFoodId(null);
    setIsCreateFoodOpen(true);
  }, []);

  const editCustomFood = useCallback((productId: number) => {
    if (productId >= 0) return; // только блюда пользователя
    if (isNavigationSettling()) return;
    setEditFoodId(-productId);
    setIsCreateFoodOpen(true);
  }, []);

  const closeCreateFood = useCallback(() => {
    setIsCreateFoodOpen(false);
    setEditFoodId(null);
  }, []);

  // Блюдо создано/изменено: закрываем только модуль — список остаётся открытым,
  // и блюдо уже видно в нём (useCustomFoodsVersion обновился). После правки состава
  // меняются калории и %DV старых записей, поэтому дневник перечитываем.
  const handleFoodCreated = useCallback(() => {
    if (editFoodId !== null) setDiaryVersion((v) => v + 1);
    closeCreateFood();
  }, [editFoodId, closeCreateFood]);

  // Блюдо удалено вместе со своими записями дневника — дневник тоже перечитываем.
  const handleFoodDeleted = useCallback(() => {
    setDiaryVersion((v) => v + 1);
    closeCreateFood();
  }, [closeCreateFood]);

  // "Назад" (Android): окна могут быть открыты одновременно, поэтому
  // сначала закрываем верхнее (количество / создание блюда), и только потом — список.
  // Свой "Назад" у модуля создания блюда (с вложенными шторками) — внутри CreateFoodSheet.
  useBackHandler(() => {
    setIsAddSheetOpen(false);
    return true;
  }, isAddSheetOpen && !isQuantitySheetOpen && !isCreateFoodOpen);
  useBackHandler(() => {
    handleQuantityClose();
    return true;
  }, isQuantitySheetOpen);

  const value = useMemo<AddFoodContextValue>(
    () => ({ openAddFood, setPreferredMeal, editCustomFood, diaryVersion }),
    [openAddFood, setPreferredMeal, editCustomFood, diaryVersion]
  );

  return (
    <AddFoodContext.Provider value={value}>
      {children}

      {/* Шторки рендерим в <body>, чтобы они гарантированно были выше навбара
          (z-index 1000/1100 против 10 — в одном корневом контексте наложения). */}
      <BodyPortal>
        <AddFoodSheet
          open={isAddSheetOpen}
          onClose={() => setIsAddSheetOpen(false)}
          onSelectProduct={handleSelectProduct}
          onCreateFood={handleCreateFoodOpen}
          onEditCustom={(product: DiaryProduct) => editCustomFood(product.id)}
          showPacksHint
        />

        <CreateFoodSheet
          open={isCreateFoodOpen}
          onClose={closeCreateFood}
          onCreated={handleFoodCreated}
          editId={editFoodId}
          onDeleted={handleFoodDeleted}
        />

        <QuantitySheet
          open={isQuantitySheetOpen}
          product={selectedProduct}
          onClose={handleQuantityClose}
          onAdd={handleQuantityAdd}
          userProfile={profile}
        />
      </BodyPortal>
    </AddFoodContext.Provider>
  );
}