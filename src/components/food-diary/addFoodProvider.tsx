"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { addDays, format } from "date-fns";
import { ru, enUS } from "date-fns/locale";
import { useLocale, useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import type { DiaryProduct } from "@/components/food-diary/addFoodSheet";
import BodyPortal from "@/components/BodyPortal";
import { addDiaryEntry, deleteDiaryRows, insertDiaryRows } from "@/lib/diary";
import { DIARY_CHANGED_EVENT, notifyDiaryChanged } from "@/lib/reminderEvents";
import { markProductUsed } from "@/lib/recentProducts";
import { getWaterByDate, setWaterByDate, WATER_MAX_ML } from "@/lib/water";
import type { VoiceMeal } from "@/lib/voiceFood";
import type { VoiceSave } from "@/components/food-diary/voiceFoodSheet";
import diaryStyles from "@/app/food-diary/foodDiary.module.css";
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
const VoiceFoodSheet = dynamic(() => import("@/components/food-diary/voiceFoodSheet"), { ssr: false });

const VOICE_CHECK_DELAY_MS = 2500;
const UNDO_MS = 7000;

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
   * Тот же список, но продукты уходят в план на дату date (yyyy-MM-dd).
   * Список не закрывается после каждого продукта — план обычно собирают из
   * нескольких. Без meal приём пищи выбирают в окне количества.
   */
  openAddFoodForPlan: (date: string, meal?: MealType) => void;
  /**
   * Тот же список, но выбранное не пишется в дневник, а отдаётся в onPick —
   * так меню собирают в окне «Составить план» и сохраняют всё разом.
   */
  pickFood: (title: string, onPick: (product: DiaryProduct, grams: number) => void) => void;
  /**
   * Дневник сообщает, что открыт будущий день: тогда и «+» в нижнем меню
   * добавляет в план этого дня, а не на сегодня. null — обычное поведение.
   */
  setPlanDay: (date: string | null) => void;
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
  /** Запись еды голосом. null — на этом телефоне нет распознавания речи. */
  openVoice: (() => void) | null;
  /** Увеличивается после каждой успешной записи — по нему дневник перезагружает список. */
  diaryVersion: number;
};

type PlanTarget =
  | { date: string; meal: MealType | null }
  | { title: string; onPick: (product: DiaryProduct, grams: number) => void };

const AddFoodContext = createContext<AddFoodContextValue | null>(null);

export function useAddFood(): AddFoodContextValue {
  const ctx = useContext(AddFoodContext);
  if (!ctx) {
    throw new Error("useAddFood must be used inside <AddFoodProvider>");
  }
  return ctx;
}

export default function AddFoodProvider({ children }: { children: ReactNode }) {
  const t = useTranslations("FoodDiary");
  const locale = useLocale();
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
  // Куда добавляем: null — на сегодня; иначе — план на дату (и приём пищи, если
  // его уже выбрали на экране дня). State: от него зависит вид обеих шторок.
  const [plan, setPlan] = useState<PlanTarget | null>(null);
  // Сколько блюд добавлено в план за одно открытие списка — «Готово · 3»
  const [planAdded, setPlanAdded] = useState(0);
  const planDayRef = useRef<string | null>(null);
  const setPlanDay = useCallback((date: string | null) => {
    planDayRef.current = date;
  }, []);

  // План изменили в обход этого окна (копирование дня, очистка, позже — ИИ-чат):
  // поднимаем diaryVersion, чтобы дневник и статистика перечитались.
  useEffect(() => {
    const bump = () => setDiaryVersion((v) => v + 1);
    window.addEventListener(DIARY_CHANGED_EVENT, bump);
    return () => window.removeEventListener(DIARY_CHANGED_EVENT, bump);
  }, []);

  // Есть ли микрофон с распознаванием — узнаём, когда экран уже показан
  const [hasVoice, setHasVoice] = useState(false);
  const [isVoiceOpen, setIsVoiceOpen] = useState(false);
  const [voiceMeal, setVoiceMeal] = useState<VoiceMeal | null>(null);
  const [undo, setUndo] = useState<{ text: string; run: () => Promise<void> } | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => {
      import("@/lib/speech")
        .then(({ isSpeechAvailable }) => isSpeechAvailable())
        .then(setHasVoice)
        .catch((e) => console.error("Распознавание речи:", e));
    }, VOICE_CHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [undo]);

  const setPreferredMeal = useCallback((meal: MealFilter) => {
    preferredMealRef.current = meal;
  }, []);

  const openSheet = useCallback((target: PlanTarget | null) => {
    // Не открываем список, если это «хвостовой» клик во время/сразу после смены
    // страницы: страница ещё выезжает, и под пальцем может оказаться кнопка «Add».
    if (isNavigationSettling()) return;

    setPlan(target);
    setPlanAdded(0);
    track(AnalyticsEvent.AddFoodOpen, target ? { target: "plan" } : undefined);
    // Профиль (вес, рост, пол) мог измениться в настройках, пока провайдер
    // жил в layout — перечитываем при каждом открытии.
    getUserProfile()
      .then(setProfile)
      .catch((e) => console.error("Не удалось загрузить профиль:", e));
    setIsAddSheetOpen(true);
  }, []);

  // Без аргументов: кнопка «Add» в навбаре передаёт сюда событие клика
  const openAddFood = useCallback(() => {
    const date = planDayRef.current;
    openSheet(date ? { date, meal: null } : null);
  }, [openSheet]);
  const openAddFoodForPlan = useCallback(
    (date: string, meal?: MealType) => openSheet({ date, meal: meal ?? null }),
    [openSheet]
  );
  const pickFood = useCallback<AddFoodContextValue["pickFood"]>(
    (title, onPick) => openSheet({ title, onPick }),
    [openSheet]
  );

  // Приём пищи по умолчанию: выбранный в плане, вкладка дневника или время суток.
  // Ночью не угадываем — человек выберет сам.
  const showVoice = useCallback((target: PlanTarget | null) => {
    const tab = preferredMealRef.current;
    const guess = (target && "meal" in target && target.meal) || (tab === "all" ? resolveMealByTime(new Date()) : tab);
    setVoiceMeal(guess === "uncategorized" ? null : guess);
    setIsVoiceOpen(true);
  }, []);

  // Микрофон в дневнике — тот же адресат, что у «+»
  const openVoice = useCallback(() => {
    if (isNavigationSettling()) return;
    const date = planDayRef.current;
    const target = date ? { date, meal: null } : null;
    setPlan(target);
    setPlanAdded(0);
    track(AnalyticsEvent.AddFoodOpen, { target: date ? "plan" : "today", method: "voice" });
    showVoice(target);
  }, [showVoice]);

  const saveVoice = useCallback(
    async ({ items, waterMl, dayShift }: VoiceSave) => {
      items.forEach((i) => markProductUsed(i.food.link.substring(i.food.link.lastIndexOf("/") + 1)));
      if (plan && "onPick" in plan) {
        items.forEach((i) => plan.onPick(i.food as DiaryProduct, i.grams));
        setPlanAdded((n) => n + items.length);
        setIsVoiceOpen(false);
        return;
      }
      const date = plan?.date ?? format(addDays(new Date(), dayShift), "yyyy-MM-dd");
      const status = plan || dayShift > 0 ? "planned" : "consumed";
      const ids = await insertDiaryRows(
        items.map((i) => ({
          product_id: i.food.id,
          amount: i.grams,
          date,
          meal: i.meal ?? "uncategorized",
          status,
          from_plan: 0,
        }))
      );
      const drunk = status === "consumed" ? waterMl : 0;
      const before = drunk > 0 ? await getWaterByDate(date) : 0;
      if (drunk > 0) await setWaterByDate(date, Math.min(WATER_MAX_ML, before + drunk));
      notifyDiaryChanged();
      track(AnalyticsEvent.FoodAdded, { entry_status: status, method: "voice", count: items.length });
      setIsVoiceOpen(false);
      setIsAddSheetOpen(false);
      setUndo({
        text: t(status === "planned" ? "voicePlanned" : "voiceSaved", { count: items.length }),
        run: async () => {
          await deleteDiaryRows(ids);
          if (drunk > 0) await setWaterByDate(date, before);
          notifyDiaryChanged();
        },
      });
    },
    [plan, t]
  );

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
      status: "consumed" | "planned" = "consumed",
      chosenMeal?: MealType
    ) => {
      if (plan && "onPick" in plan) {
        plan.onPick(product, grams);
        setPlanAdded((n) => n + 1);
        setIsQuantitySheetOpen(false);
        setSelectedProduct(null);
        return;
      }

      // Обычное добавление — всегда на сегодня; из плана будущего дня — на его дату
      const dateStr = plan?.date ?? format(new Date(), "yyyy-MM-dd");
      if (plan) status = "planned";
      const preferred = preferredMealRef.current;
      const meal: MealType =
        chosenMeal ??
        plan?.meal ??
        (preferred === "all" ? resolveMealByTime(new Date()) : preferred);

      try {
        await addDiaryEntry(product.id, grams, dateStr, meal, status);
        track(AnalyticsEvent.FoodAdded, {
          meal_type: meal,
          entry_status: status,
          ...(plan ? { target: "future_plan" } : {}),
        });
        setDiaryVersion((v) => v + 1);
        // Запись успешно сохранена («Добавить» или «В план») — закрываем и список.
        // При ошибке список остаётся открытым, чтобы можно было повторить.
        // План будущего дня собирают из нескольких блюд — список не закрываем.
        if (plan) setPlanAdded((n) => n + 1);
        else setIsAddSheetOpen(false);
      } catch (e) {
        console.error("Не удалось добавить запись:", e);
      } finally {
        setIsQuantitySheetOpen(false);
        setSelectedProduct(null);
      }
    },
    [plan]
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
  }, isAddSheetOpen && !isQuantitySheetOpen && !isCreateFoodOpen && !isVoiceOpen);
  useBackHandler(() => {
    handleQuantityClose();
    return true;
  }, isQuantitySheetOpen);

  const value = useMemo<AddFoodContextValue>(
    () => ({ openAddFood, openAddFoodForPlan, pickFood, setPlanDay, setPreferredMeal, editCustomFood, openVoice: hasVoice ? openVoice : null, diaryVersion }),
    [openAddFood, openAddFoodForPlan, pickFood, setPlanDay, setPreferredMeal, editCustomFood, hasVoice, openVoice, diaryVersion]
  );

  const closeVoice = useCallback(() => setIsVoiceOpen(false), []);

  // «Завтрак · чт, 24 дек.» — видно, куда именно попадёт продукт
  const picking = plan !== null && "onPick" in plan;
  const planTitle = !plan
    ? undefined
    : "onPick" in plan
      ? plan.title
      : [
        plan.meal ? t(`meals.${plan.meal}`) : t("planShort"),
        format(new Date(`${plan.date}T00:00:00`), "EEEEEE, d MMM", { locale: locale === "ru" ? ru : enUS }),
      ].join(" · ");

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
          // из «Составить план» в настройки не уводим: несохранённое меню пропало бы
          showPacksHint={!picking}
          title={planTitle}
          closeLabel={planAdded > 0 ? t("planDone", { count: planAdded }) : undefined}
          onVoice={hasVoice ? () => showVoice(plan) : undefined}
        />

        {isVoiceOpen && (
          <VoiceFoodSheet
            title={planTitle}
            meal={voiceMeal}
            fixed={picking || (plan !== null && "meal" in plan && plan.meal !== null)}
            onClose={closeVoice}
            onSave={saveVoice}
          />
        )}

        {undo && (
          <div className={diaryStyles["undo-bar"]} role="status">
            <span className={diaryStyles["undo-text"]}>{undo.text}</span>
            <button
              type="button"
              className={diaryStyles["undo-btn"]}
              onClick={() => {
                setUndo(null);
                undo.run().catch((e) => console.error("Не удалось отменить:", e));
              }}
            >
              {t("undo")}
            </button>
          </div>
        )}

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
          planOnly={plan !== null}
          askMeal={plan !== null && "meal" in plan && plan.meal === null}
        />
      </BodyPortal>
    </AddFoodContext.Provider>
  );
}