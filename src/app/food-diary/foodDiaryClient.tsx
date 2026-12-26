"use client";

import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import Link from "next/link";
import Image from "next/image";
import { useLocale, useTranslations } from "next-intl";
import { useBackHandler } from "@/lib/backHandler";
import {
  addMonths,
  subMonths,
  startOfMonth,
  endOfMonth,
  startOfWeek,
  endOfWeek,
  addDays,
  differenceInCalendarDays,
  isSameDay,
  isToday,
  isSameMonth,
  format,
} from "date-fns";
import { ru, enUS } from "date-fns/locale";
import styles from "./foodDiary.module.css";
import BodyPortal from "@/components/BodyPortal";
import DailyValueModule, { NutrientClickInfo } from "@/components/daily-value/dailyValueModule";
import dynamic from "next/dynamic";
import type { DiaryProduct } from "@/components/food-diary/addFoodSheet";
import DeleteConfirmSheet from "@/components/food-diary/deleteConfirmSheet";
import type { NutrientDetailInfo } from "@/components/food-diary/nutrientDetailSheet";
import {
  computeDailyValueData,
  computeNutrientBreakdown,
  emptyDailyValueData,
  getTopProductsForNutrient,
  NutrientBreakdownRow,
  slugForNutrientKey,
  TopProductForNutrient,
} from "@/lib/dailyValue";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { useAddFood, type MealType, type MealFilter } from "@/components/food-diary/addFoodProvider";

import { AnalyticsEvent, track } from "@/lib/analytics";

import {
  deleteDiaryEntry,
  updateDiaryEntry,
  confirmPlannedEntry,
  getDiaryEntriesByDate,
  getDayMarksInRange,
} from "@/lib/diary";
import {
  PLAN_HORIZON_DAYS,
  clearMealPlan,
  isPlannableDate,
  restorePlan,
  snapshotPlan,
  type PlanSnapshot,
} from "@/lib/mealPlan";
import {
  DayStrip,
  PlanDayView,
  PlanSheet,
  TomorrowCard,
  stripRange,
} from "@/components/food-diary/mealPlanner";

import { parseServingInfo, formatAmountLabel } from "@/lib/servingInfo";
import { useServingUnitLabels } from "@/lib/useServingUnitLabels";
import { loadProductDetail } from "@/lib/productDetail";
import { loadCustomFoods, useCustomFoodsVersion } from "@/lib/customFoods";
import { getUserProfile, UserProfile } from "@/lib/userProfile";
import WaterModule from "@/components/food-diary/waterModule";
import FoodTipCard from "@/components/food-diary/foodTipCard";
import {
  WATER_MAX_ML,
  calcWaterGoalMl,
  getWaterByDate,
  setWaterByDate,
} from "@/lib/water";
import { OPEN_DIARY_DATE_EVENT, takeRequestedDiaryDate } from "@/lib/reminderEvents";
import { requestWaterReminderSync } from "@/lib/waterReminders";

import { getCatalogProductsByIds } from "@/lib/productsIndex";
import { useCatalogVersion } from "@/lib/catalog/catalogEvents";
import { useDecor } from "@/lib/decor";

// Шторки открываются по действию пользователя — их код грузится отдельным чанком,
// не задерживая первый показ дневника.
const ShoppingList = dynamic(() => import("@/components/food-diary/shoppingList"), { ssr: false });
const QuantitySheet = dynamic(() => import("@/components/food-diary/quantitySheet"), { ssr: false });
const NutrientDetailSheet = dynamic(() => import("@/components/food-diary/nutrientDetailSheet"), {
  ssr: false,
});
// productDetails is now one file per product slug (see lib/productDetail.ts)
// instead of a single productDetails.json — loaded on demand below.

// ---- Types ----
type DayTone = "green" | "coral" | "muted" | "planned";

type FoodEntry = {
  id: number; // id строки в diary
  productId: number;
  emoji: string;
  label: string;
  amount: string;
  grams: number;
  meal: MealType;
  calories: number; // kcal for this entry's amount (product.calories is per 100g)
  // 'consumed' — обычная съеденная запись (учитывается в суточной норме).
  // 'planned' — запланированный приём пищи (лежит в "Daily Plan", в
  // суточную норму не считается, пока не подтверждён).
  status: "consumed" | "planned";
  // true, если эта 'consumed' запись появилась через подтверждение плана
  // ("Have you consumed this planned meal?" → Yes) — включает бейдж
  // "from your daily plan" в списке Consumed.
  fromPlan: boolean;
};

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

// Tabs shown above the intake list, in display order. "all" has no
// time-based auto-assignment target of its own — see resolveMealByTime in addFoodProvider.
const MEAL_TABS: { key: MealFilter; icon: string }[] = [
  { key: "all", icon: "/food-diary/meal.svg" },
  { key: "breakfast", icon: "/food-diary/breakfast.svg" },
  { key: "lunch", icon: "/food-diary/lunch.svg" },
  { key: "dinner", icon: "/food-diary/dinner.svg" },
  { key: "snacks", icon: "/food-diary/snacks.svg" },
];

const MEAL_FALLBACK_LABELS: Record<MealFilter, string> = {
  all: "All",
  breakfast: "Breakfast",
  lunch: "Lunch",
  dinner: "Dinner",
  snacks: "Snacks",
  uncategorized: "Uncategorized",
};


// Последнее состояние сегодняшнего дня. Возврат на вкладку «Дневник» сразу
// показывает его, а свежие данные из базы подставляются следом — без пустого экрана.
type KeptDay = {
  key: string;
  entryList: FoodEntry[];
  dayProducts: Map<number, DiaryProduct>;
  dailyValueData: ReturnType<typeof emptyDailyValueData>;
  dayMarks: { consumed: Set<string>; planned: Set<string> };
  profile: UserProfile | null;
  waterMl: number;
};
let keptDay: KeptDay | null = null;

const FoodDiaryClient = () => {
  const locale = useLocale();
  const t = useTranslations("FoodDiary");
  const navBar = useTranslations("navBar");
  // Локализованные единицы (г / мл / шт) для подписей количества в intake-list
  const unitLabels = useServingUnitLabels();

  // Same graceful-fallback pattern already used in QuantitySheet — lets
  // the nutrient-detail sheet's title text ship before messages/*.json
  // gets the new "vitaminSingular" key.
  const tt = (key: string, fallback: string) => {
    try {
      const value = t(key);
      return value === key ? fallback : value;
    } catch {
      return fallback;
    }
  };

  // Сезонная картинка вверху страницы (пакет с CDN, см. lib/decor.ts)
  const decor = useDecor();

  const today = useMemo(() => new Date(), []);
  const todayStr = useMemo(() => format(today, "yyyy-MM-dd"), [today]);

  const [viewMonth, setViewMonth] = useState(() => startOfMonth(today));
  const [selectedDate, setSelectedDate] = useState(() => today);
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [selectedMeal, setSelectedMeal] = useState<MealFilter>("all");
  const keptKey = `${todayStr}|${locale}`;
  const [kept] = useState(() => (keptDay?.key === keptKey ? keptDay : null));
  const [entryList, setEntryList] = useState<FoodEntry[]>(kept?.entryList ?? []);
  // Какой день сейчас лежит в entryList: при быстром листании ленты дней ответы
  // базы могут прийти не по порядку, и чужой день показывать нельзя.
  const [loadedDate, setLoadedDate] = useState<string | null>(kept ? todayStr : null);
  const requestedDate = useRef<string>("");
  // Отметки календаря: дни, где что-то съедено, и дни, где есть план
  const [dayMarks, setDayMarks] = useState<KeptDay["dayMarks"]>(
    () => kept?.dayMarks ?? { consumed: new Set(), planned: new Set() }
  );

  // Добавление продукта (AddFoodSheet + QuantitySheet) живёт в AddFoodProvider
  // и общее для всех страниц с нижним меню.
  const { openAddFood, openAddFoodForPlan, setPlanDay, setPreferredMeal, openVoice, diaryVersion } = useAddFood();

  // ---- План на будущие дни ----
  // Сегодня и прошлые дни — обычный дневник. Будущий день — отдельный экран
  // (PlanDayView): только план, без вкладок, воды и отметок «съедено».
  const selectedStr = format(selectedDate, "yyyy-MM-dd");
  const isFutureDay = selectedStr > todayStr;
  const canPlanDay = isPlannableDate(selectedStr);

  // «+» в нижнем меню на будущем дне добавляет в его план, а не на сегодня
  useEffect(() => {
    setPlanDay(isFutureDay && canPlanDay ? selectedStr : null);
    return () => setPlanDay(null);
  }, [isFutureDay, canPlanDay, selectedStr, setPlanDay]);

  // Окно «Составить план»: с какого дня начинать и (для «повторить») какой день копируем
  const [planner, setPlanner] = useState<{ startDate: string; sourceDate?: string } | null>(null);

  const [isShopping, setIsShopping] = useState(false);

  // «План добавлен · Отменить»: вместо вопросов «вы уверены?» любое действие
  // с планом можно вернуть, пока видна эта полоска.
  const [undo, setUndo] = useState<{ text: string; snapshot: PlanSnapshot } | null>(null);
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), 7000);
    return () => window.clearTimeout(timer);
  }, [undo]);

  // Редактирование уже добавленной записи (клик по элементу intake-list)
  const [isEditSheetOpen, setIsEditSheetOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<FoodEntry | null>(null);

  // Подтверждение удаления записи (клик по иконке корзины)
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);
  const [deletingEntry, setDeletingEntry] = useState<FoodEntry | null>(null);

  // Подтверждение запланированного приёма пищи ("Have you consumed this
  // planned meal?" — появляется по клику на чекбокс у записи в Daily Plan)
  const [isPlanConfirmOpen, setIsPlanConfirmOpen] = useState(false);
  const [confirmingPlanEntry, setConfirmingPlanEntry] = useState<FoodEntry | null>(null);

  // Разбивка нутриента по продуктам (клик по кольцу/бару в DailyValueModule)
  const [isNutrientSheetOpen, setIsNutrientSheetOpen] = useState(false);
  const [nutrientInfo, setNutrientInfo] = useState<NutrientDetailInfo | null>(null);
  const [nutrientPercent, setNutrientPercent] = useState(0);
  // Additional %DV the clicked nutrient would reach if today's planned
  // (not-yet-eaten) meals were also consumed — see computeNutrientBreakdown's
  // plannedPercent doc in lib/dailyValue.ts.
  const [nutrientPlannedPercent, setNutrientPlannedPercent] = useState(0);
  const [nutrientRows, setNutrientRows] = useState<NutrientBreakdownRow[]>([]);
  // Same shape, for today's planned (not-yet-eaten) meals — powers the
  // "Daily Plan" list under Consumption in the sheet.
  const [nutrientPlannedRows, setNutrientPlannedRows] = useState<NutrientBreakdownRow[]>([]);
  const [nutrientLoading, setNutrientLoading] = useState(false);
  const [nutrientRecommendedLabel, setNutrientRecommendedLabel] = useState<string | null>(null);
  const [nutrientUlLabel, setNutrientUlLabel] = useState<string | null>(null);
  const [nutrientUlPercent, setNutrientUlPercent] = useState<number | null>(null);
  const [nutrientConsumedLabel, setNutrientConsumedLabel] = useState<string | null>(null);
  // Replaces a plain isOverLimit boolean: "danger" is a real, any-source UL
  // risk; "info" is an over-UL flag for a nutrient whose limit applies to
  // supplements specifically (folate, niacin, ...) — see the ulMode comment
  // in lib/dailyValue.ts. nutrientUlNote is the short explanation shown
  // alongside it, resolved to the active locale by computeNutrientBreakdown.
  const [nutrientUlSeverity, setNutrientUlSeverity] = useState<"none" | "info" | "danger">("none");
  const [nutrientUlNote, setNutrientUlNote] = useState<string | null>(null);
  const [topProducts, setTopProducts] = useState<TopProductForNutrient[]>([]);
  const [topProductsLoading, setTopProductsLoading] = useState(false);

const dateFnsLocale = useMemo(() => (locale === "ru" ? ru : enUS), [locale]);
  // ---- Локализованные данные продуктов ----
  // Блюда пользователя (Create Food) лежат в SQLite, а не в products.json, поэтому
  // подмешиваем их к каталогу сами — иначе записи с их id превращаются в "Unknown product".
  const customVersion = useCustomFoodsVersion();
  const [customFoods, setCustomFoods] = useState<DiaryProduct[]>([]);
  // false, пока блюда не загружены — до этого записи не грузим, чтобы не мелькало "Unknown product"
  const [customReady, setCustomReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadCustomFoods(locale)
      .then((list) => {
        // не меняем ссылку, если блюд нет — иначе productMap пересоберётся зря
        if (!cancelled) setCustomFoods((prev) => (prev.length === 0 && list.length === 0 ? prev : list));
      })
      .catch((e) => console.error("Не удалось загрузить свои блюда:", e))
      .finally(() => {
        if (!cancelled) setCustomReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [locale, customVersion]);

  // Продукты каталога — только те, что есть в записях выбранного дня: они
  // догружаются из справочной базы вместе с записями (loadEntriesForDate),
  // весь каталог в память не загружается.
  const [dayProducts, setDayProducts] = useState<Map<number, DiaryProduct>>(() => kept?.dayProducts ?? new Map());
  // меняется после импорта/удаления пакета продуктов — записи дня перечитываются
  const catalogVersion = useCatalogVersion();

  const productMap = useMemo(() => {
    const map = new Map<number, DiaryProduct>(dayProducts);
    customFoods.forEach((p) => map.set(p.id, p)); // id блюд отрицательные — с каталогом не пересекаются
    return map;
  }, [dayProducts, customFoods]);

  // Personal info (birth date + gender) needed to resolve which DRI
  // bracket applies — loaded once, from the same storage onboarding writes to.
  const [profile, setProfile] = useState<UserProfile | null>(kept?.profile ?? null);
  // Нормы зависят от профиля: пока он не прочитан, ничего не считаем — иначе
  // при запуске весь расчёт (сегодня + 30 дней графика) выполнялся бы дважды.
  const [profileReady, setProfileReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    getUserProfile()
      .then((p) => {
        if (!cancelled) setProfile(p);
      })
      .catch((e) => console.error("Не удалось прочитать профиль:", e))
      .finally(() => {
        if (!cancelled) setProfileReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // computeDailyValueData is now async (it loads per-product nutrient files
  // and the user's personal DRI), so its result lives in state instead of a
  // synchronous useMemo.
  const [dailyValueData, setDailyValueData] = useState(() => kept?.dailyValueData ?? emptyDailyValueData());

  useEffect(() => {
    if (!profileReady) return;
    let cancelled = false;

    // Для будущего дня план и есть содержимое дня: показываем, что он даст, целиком
    const main = isFutureDay ? "planned" : "consumed";
    const pick = (status: FoodEntry["status"]) =>
      entryList.filter((e) => e.status === status).map((e) => ({ productId: e.productId, grams: e.grams }));

    computeDailyValueData(
      pick(main),
      productMap,
      profile,
      isFutureDay ? [] : pick("planned")
    ).then((data) => {
      if (!cancelled) setDailyValueData(data);
    });

    return () => {
      cancelled = true;
    };
  }, [entryList, productMap, profile, profileReady, isFutureDay]);

  // ---- Вода ----
  // Норма считается из веса и пола в профиле; сам объём хранится по дням
  // в таблице water_log (см. lib/water.ts).
  const [waterMl, setWaterMl] = useState(kept?.waterMl ?? 0);
  const waterGoalMl = useMemo(() => calcWaterGoalMl(profile), [profile]);

  useEffect(() => {
    let cancelled = false;
    getWaterByDate(format(selectedDate, "yyyy-MM-dd"))
      .then((ml) => {
        if (!cancelled) setWaterMl(ml);
      })
      .catch((e) => console.error("Не удалось загрузить воду:", e));
    return () => {
      cancelled = true;
    };
  }, [selectedDate, diaryVersion]);

  const changeWater = async (deltaMl: number) => {
    if (!isToday(selectedDate)) return; // вода редактируется только за сегодня

    const next = Math.min(WATER_MAX_ML, Math.max(0, waterMl + deltaMl));
    if (next === waterMl) return;

    const previous = waterMl;
    setWaterMl(next);
    try {
      await setWaterByDate(format(selectedDate, "yyyy-MM-dd"), next);
      track(deltaMl > 0 ? AnalyticsEvent.WaterAdded : AnalyticsEvent.WaterRemoved);
      // Прогресс изменился — перепланируем напоминания на сегодня
      requestWaterReminderSync();
    } catch (e) {
      console.error("Не удалось сохранить воду:", e);
      setWaterMl(previous);
    }
  };

  // ---- Сетка недель ----
  const weeks = useMemo(() => {
    const gridStart = startOfWeek(startOfMonth(viewMonth), { weekStartsOn: 1 });
    const gridEnd = endOfWeek(endOfMonth(viewMonth), { weekStartsOn: 1 });

    const days: Date[] = [];
    let cursor = gridStart;
    while (cursor <= gridEnd) {
      days.push(cursor);
      cursor = addDays(cursor, 1);
    }

    const result: Date[][] = [];
    for (let i = 0; i < days.length; i += 7) {
      result.push(days.slice(i, i + 7));
    }
    return result;
  }, [viewMonth]);

  // ---- Загрузка записей за выбранный день ----
  const loadEntriesForDate = useCallback(
    async (date: Date) => {
      const dateStr = format(date, "yyyy-MM-dd");
      requestedDate.current = dateStr;
      const rows = await getDiaryEntriesByDate(dateStr);
      const productLocale = locale === "ru" ? "ru" : "en";

      // Один запрос к базе каталога за всеми продуктами дня (+ свои блюда из памяти)
      const catalogProducts = (await getCatalogProductsByIds(
        locale,
        rows.map((r) => r.product_id)
      )) as Map<number, DiaryProduct>;
      const dayMap = new Map<number, DiaryProduct>(catalogProducts);
      customFoods.forEach((p) => dayMap.set(p.id, p));

      const mapped: FoodEntry[] = await Promise.all(
        rows.map(async (row) => {
          const product = dayMap.get(row.product_id);

          if (!product) {
            return {
              id: row.id,
              productId: row.product_id,
              emoji: "/nothing-found.svg",
              label: "Unknown product",
              amount: `${row.amount} ${unitLabels.g}`,
              grams: row.amount,
              meal: (row.meal as MealType) || "uncategorized",
              calories: 0,
              status: (row.status as "consumed" | "planned") || "consumed",
              fromPlan: !!row.from_plan,
            };
          }

          const slug = product.link.substring(product.link.lastIndexOf("/") + 1);
          const detail = await loadProductDetail(productLocale, slug);
          const servingInfo = parseServingInfo(detail?.macroTitle);

          // product.calories — energy per 100g (same baseline shown in
          // AddFoodSheet's product list), scaled to the grams actually eaten.
          const kcal = Math.round((product.calories * row.amount) / 100);

          return {
            id: row.id,
            productId: row.product_id,
            emoji: product.image,
            label: product.name,
            amount: formatAmountLabel(row.amount, servingInfo, unitLabels),
            grams: row.amount,
            meal: (row.meal as MealType) || "uncategorized",
            calories: kcal,
            status: (row.status as "consumed" | "planned") || "consumed",
            fromPlan: !!row.from_plan,
          };
        })
      );

      if (requestedDate.current !== dateStr) return; // уже выбран другой день
      setDayProducts(catalogProducts);
      setEntryList(mapped);
      setLoadedDate(dateStr);
    },
    // catalogVersion — после импорта пакета продукты дня берутся из обновлённого каталога
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [customFoods, locale, unitLabels, catalogVersion]
  );

  // ---- Загрузка "покрашенных" дат для текущей сетки календаря ----
  // Календарь показывает месяц, лента дней — месяц назад и две недели вперёд.
  // Строки, а не даты: при выборе другого дня диапазон обычно тот же, и лишнего
  // запроса к базе нет.
  const [marksFrom, marksTo] = useMemo(() => {
    const lastWeek = weeks[weeks.length - 1];
    const strip = stripRange(today, selectedDate);
    const keys = [weeks[0][0], lastWeek[lastWeek.length - 1], strip.from, strip.to]
      .map((d) => format(d, "yyyy-MM-dd"))
      .sort();
    return [keys[0], keys[keys.length - 1]];
  }, [weeks, today, selectedDate]);

  const loadDatesWithEntries = useCallback(async () => {
    setDayMarks(await getDayMarksInRange(marksFrom, marksTo));
  }, [marksFrom, marksTo]);

  useEffect(() => {
    if (!profileReady || selectedStr !== todayStr || loadedDate !== todayStr) return;
    keptDay = { key: keptKey, entryList, dayProducts, dailyValueData, dayMarks, profile, waterMl };
  }, [keptKey, selectedStr, todayStr, loadedDate, entryList, dayProducts, dailyValueData, dayMarks, profile, profileReady, waterMl]);

  // Растёт после каждого изменения дневника — по нему пересчитывается график над лентой
  const [diaryRevision, setDiaryRevision] = useState(0);
  const refreshDiary = async () => {
    await loadEntriesForDate(selectedDate);
    await loadDatesWithEntries();
    setDiaryRevision((v) => v + 1);
  };

  useEffect(() => {
    if (!customReady) return; // ждём свои блюда, чтобы их записи не показались как "Unknown product"
    loadEntriesForDate(selectedDate);
  }, [selectedDate, loadEntriesForDate, customReady]);

  useEffect(() => {
    loadDatesWithEntries();
  }, [loadDatesWithEntries]);

  const getDayTone = (date: Date): DayTone => {
    if (!isSameMonth(date, viewMonth)) return "muted";

    const key = format(date, "yyyy-MM-dd");
    // будущее: выделяем дни, на которые уже есть план
    if (key > todayStr) return dayMarks.planned.has(key) ? "planned" : "muted";

    return dayMarks.consumed.has(key) ? "green" : "coral";
  };

  // Точка под числом — на этот день есть неотмеченный план
  const hasPlanMark = (date: Date) => dayMarks.planned.has(format(date, "yyyy-MM-dd"));

  const handleSelectDate = (date: Date) => {
    track(AnalyticsEvent.DiaryDateSelect, { is_today: isToday(date) });
    setSelectedDate(date);
    if (!isSameMonth(date, viewMonth)) {
      setViewMonth(startOfMonth(date));
    }
    setIsCalendarOpen(false);
  };

  // «Посмотреть» в чате помощника: открыть день, о котором шла речь
  useEffect(() => {
    const openRequested = () => {
      const date = takeRequestedDiaryDate();
      if (date) handleSelectDate(new Date(`${date}T00:00:00`));
    };
    openRequested();
    window.addEventListener(OPEN_DIARY_DATE_EVENT, openRequested);
    return () => window.removeEventListener(OPEN_DIARY_DATE_EVENT, openRequested);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handleSelectDate меняет только состояние
  }, []);

  const goPrevMonth = () => setViewMonth((m) => subMonths(m, 1));
  const goNextMonth = () => setViewMonth((m) => addMonths(m, 1));

  const removeEntry = async (id: number, entryStatus?: "consumed" | "planned") => {
    // страховка: удалять можно за сегодня, а в будущих днях — только план
    if (!isToday(selectedDate) && !(isFutureDay && entryStatus === "planned")) return;

    const dateStr = format(selectedDate, "yyyy-MM-dd");
    try {
      await deleteDiaryEntry(id, dateStr);
      track(AnalyticsEvent.FoodRemoved, entryStatus ? { entry_status: entryStatus } : undefined);
      await refreshDiary();
    } catch (e) {
      console.error("Не удалось удалить запись:", e);
    }
  };

  // Сообщаем провайдеру выбранную вкладку: на конкретной вкладке
  // (Breakfast/Lunch/Dinner/Snacks) продукт уходит именно туда, на "All" —
  // категория определяется по времени (см. resolveMealByTime в провайдере).
  useEffect(() => {
    setPreferredMeal(selectedMeal);
    return () => setPreferredMeal("all");
  }, [selectedMeal, setPreferredMeal]);

  // Запись могли добавить через кнопку "Add" в нижнем меню — перезагружаем список.
  const handledDiaryVersion = useRef(diaryVersion);
  useEffect(() => {
    if (handledDiaryVersion.current === diaryVersion) return;
    handledDiaryVersion.current = diaryVersion;

    // Запись могла уйти на сегодня или в план выбранного будущего дня
    // (а через копирование плана — на любой день), поэтому перечитываем
    // выбранный день всегда — это один запрос.
    void refreshDiary();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- только при изменении дневника
  }, [diaryVersion]);

  // ---- Редактирование существующей записи ----
  const handleEntryClick = (entry: FoodEntry) => {
    // редактирование: сегодня — всё, в будущих днях — план
    if (!isToday(selectedDate) && !(isFutureDay && entry.status === "planned")) return;
    if (!productMap.has(entry.productId)) return; // неизвестный продукт нечем редактировать
    setEditingEntry(entry);
    setIsEditSheetOpen(true);
  };

  const handleEditClose = () => {
    setIsEditSheetOpen(false);
    setEditingEntry(null);
  };

  const handleEditSave = async (_product: DiaryProduct, _amountLabel: string, grams: number) => {
    if (!editingEntry) return;
    const dateStr = format(selectedDate, "yyyy-MM-dd");

    try {
      await updateDiaryEntry(editingEntry.id, grams, dateStr);
      track(AnalyticsEvent.FoodEdited, { entry_status: editingEntry.status });
      await refreshDiary();
    } catch (e) {
      console.error("Не удалось обновить запись:", e);
    } finally {
      setIsEditSheetOpen(false);
      setEditingEntry(null);
    }
  };

  // ---- Подтверждение удаления записи ----
  const handleTrashClick = (entry: FoodEntry) => {
    setDeletingEntry(entry);
    setIsDeleteConfirmOpen(true);
  };

  const handleDeleteClose = () => {
    setIsDeleteConfirmOpen(false);
    setDeletingEntry(null);
  };

  const handleDeleteConfirm = async () => {
    if (!deletingEntry) return;
    await removeEntry(deletingEntry.id, deletingEntry.status);
    setIsDeleteConfirmOpen(false);
    setDeletingEntry(null);
  };

  // ---- Подтверждение запланированного приёма пищи ----
  // Клик по чекбоксу у записи в Daily Plan — не сразу переводит запись в
  // Consumed, а сперва спрашивает "Have you consumed this planned meal?".
  const handlePlanCheckClick = (entry: FoodEntry) => {
    setConfirmingPlanEntry(entry);
    setIsPlanConfirmOpen(true);
  };

  const handlePlanConfirmNo = () => {
    setIsPlanConfirmOpen(false);
    setConfirmingPlanEntry(null);
  };

  // Остальные неотмеченные блюда того же приёма пищи — чтобы отметить весь обед сразу
  const sameMealPlanned = confirmingPlanEntry
    ? entryList.filter((e) => e.status === "planned" && e.meal === confirmingPlanEntry.meal)
    : [];

  const handlePlanConfirmYes = async (wholeMeal: boolean) => {
    if (!confirmingPlanEntry) return;
    const dateStr = format(selectedDate, "yyyy-MM-dd");
    const confirmed = wholeMeal ? sameMealPlanned : [confirmingPlanEntry];

    try {
      for (const entry of confirmed) await confirmPlannedEntry(entry.id, dateStr);
      setUndo(null); // снимок плана устарел: часть его уже съедена
      track(AnalyticsEvent.PlanConfirmed, { meal_type: confirmingPlanEntry.meal, count: confirmed.length });
      await refreshDiary();
    } catch (e) {
      console.error("Не удалось подтвердить план:", e);
    } finally {
      setIsPlanConfirmOpen(false);
      setConfirmingPlanEntry(null);
    }
  };

  // ---- План: удаление, очистка, отмена ----
  // Без окна подтверждения: действие сразу видно, а «Отменить» возвращает план.
  const planActionWithUndo = async (text: string, action: () => Promise<unknown>) => {
    try {
      const snapshot = await snapshotPlan([selectedStr]);
      await action(); // дневник перечитается сам (событие из lib/diary.ts)
      setUndo({ text, snapshot });
    } catch (e) {
      console.error("Не удалось изменить план:", e);
    }
  };

  const handlePlanRemove = (entry: FoodEntry) =>
    planActionWithUndo(t("undoRemoved", { name: entry.label }), () => removeEntry(entry.id, "planned"));

  const handlePlanClear = () =>
    planActionWithUndo(t("undoCleared"), async () => {
      const count = await clearMealPlan([selectedStr]);
      track(AnalyticsEvent.PlanCleared, { count, future: isFutureDay });
    });

  const handlePlanSaved = (snapshot: PlanSnapshot, days: number) => {
    track(AnalyticsEvent.PlanCopied, { days, from_repeat: Boolean(planner?.sourceDate) });
    setPlanner(null);
    setUndo({ text: t("undoSaved", { count: days }), snapshot });
  };

  const handleUndo = async () => {
    if (!undo) return;
    setUndo(null);
    try {
      await restorePlan(undo.snapshot);
    } catch (e) {
      console.error("Не удалось вернуть план:", e);
    }
  };

  const tomorrowStr = format(addDays(today, 1), "yyyy-MM-dd");

  // ---- Список записей, видимых под выбранной вкладкой (All/Breakfast/...) ----
  // "Daily value" ниже всегда считается по entryList целиком (весь день),
  // фильтр влияет только на то, что показано в списке intake-list.

  
  const visibleConsumed = useMemo(
    () =>
      entryList.filter(
        (e) => e.status === "consumed" && (selectedMeal === "all" || e.meal === selectedMeal)
      ),
    [entryList, selectedMeal]
  );

  const visiblePlanned = useMemo(
    () =>
      entryList.filter(
        (e) => e.status === "planned" && (selectedMeal === "all" || e.meal === selectedMeal)
      ),
    [entryList, selectedMeal]
  );

  // "N entries" в шапке считает только съеденное — запланированное ещё не
  // является "приёмом пищи" в прямом смысле.
  const allConsumedEntries = useMemo(
    () => entryList.filter((e) => e.status === "consumed"),
    [entryList]
  );

  const entriesCountLabel = t("entryCount", { count: allConsumedEntries.length });

  const mealLabel = (key: MealFilter) => tt(`meals.${key}`, MEAL_FALLBACK_LABELS[key]);

  const addButtonLabel =
    selectedMeal === "all"
      ? t("addFoodButton")
      : `${tt("addToMealPrefix", "Add to")} ${mealLabel(selectedMeal)}`;

  // ---- Разбивка нутриента по продуктам ----
  // Открывает сразу (с процентом, уже известным дашборду, чтобы кольцо не
  // "мигало" пустым), затем догружает точную разбивку по каждому продукту.
  const handleNutrientClick = async ({ section, key, label, percent }: NutrientClickInfo) => {
    const title = section === "vitamin" ? `${tt("vitaminSingular", "Vitamin")} ${label}` : label;

    // Для "other" (список «Other nutrients») key уже является каноническим slug.
    const slug = section === "other" ? key : slugForNutrientKey(section, key);
    track(AnalyticsEvent.NutrientDetailOpen, { section, nutrient: slug });
    const loc = locale === "ru" ? "ru" : "en";

    setNutrientInfo({
      section,
      ringLabel: label,
      title,
      // slug страницы с описанием подставляется после загрузки разбивки (см. ниже)
      slug: undefined,
    });
    setNutrientPercent(percent);
    setNutrientPlannedPercent(0);
    setNutrientRows([]);
    setNutrientPlannedRows([]);
    setNutrientRecommendedLabel(null);
    setNutrientUlLabel(null);
    setNutrientUlPercent(null);
    setNutrientConsumedLabel(null);
    setNutrientUlSeverity("none");
    setNutrientUlNote(null);
    setTopProducts([]);
    setIsNutrientSheetOpen(true);
    setNutrientLoading(true);
    setTopProductsLoading(true);

    try {
      // Кольцо в шите должно показывать ровно тот же %, что уже нарисован в
      // DailyValueModule (пришёл выше как `percent`, из dailyValueData) —
      // поэтому здесь его не трогаем. computeNutrientBreakdown считает
      // "overall" по своей собственной формуле (сумма мг / рекомендуемая
      // норма), которая может на доли процента разойтись с тем, что
      // усредняет buildSection в computeDailyValueData — а нам нужна
      // визуальная идентичность, а не отдельный источник правды. Из
      // разбивки используем список продуктов и персональную суточную норму
      // (recommendedLabel), которую дашборд не считает вообще.
      const {
        rows,
        plannedRows,
        recommendedLabel,
        ulLabel,
        ulPercent,
        consumedLabel,
        ulSeverity,
        ulNote,
        plannedPercent,
        infoSlug,
      } = await computeNutrientBreakdown(
          slug,
          entryList
            .filter((e) => e.status === (isFutureDay ? "planned" : "consumed"))
            .map((e) => ({ productId: e.productId, grams: e.grams })),
          productMap,
          profile,
          loc,
          entryList
            .filter((e) => e.status === "planned" && !isFutureDay)
            .map((e) => ({ productId: e.productId, grams: e.grams }))
        );
      setNutrientRows(rows);
      setNutrientPlannedRows(plannedRows);
      setNutrientRecommendedLabel(recommendedLabel);
      setNutrientUlLabel(ulLabel);
      setNutrientUlPercent(ulPercent);
      setNutrientConsumedLabel(consumedLabel);
      setNutrientUlSeverity(ulSeverity);
      setNutrientUlNote(ulNote);
      setNutrientPlannedPercent(plannedPercent);
      // Кнопка «More» — для любого нутриента, у которого есть страница с описанием
      setNutrientInfo((prev) => (prev ? { ...prev, slug: infoSlug ?? undefined } : prev));
    } catch (e) {
      console.error("Не удалось посчитать разбивку нутриента:", e);
    } finally {
      setNutrientLoading(false);
    }

    // Отдельно от разбивки за сегодня — топ продуктов по всему каталогу,
    // не зависит от того, что уже съедено сегодня, поэтому грузится и
    // ошибается независимо (одно не должно блокировать другое).
    try {
      // "Богатые источники" — только каталог (продукты берутся из базы), свои блюда в рейтинг не попадают
      const top = await getTopProductsForNutrient(slug, loc, 10);
      setTopProducts(top);
    } catch (e) {
      console.error("Не удалось посчитать топ продуктов по нутриенту:", e);
    } finally {
      setTopProductsLoading(false);
    }
  };

  const handleNutrientClose = () => {
    setIsNutrientSheetOpen(false);
    setNutrientInfo(null);
    setNutrientRows([]);
    setNutrientPlannedRows([]);
    setNutrientRecommendedLabel(null);
    setNutrientUlLabel(null);
    setNutrientUlPercent(null);
    setNutrientConsumedLabel(null);
    setNutrientUlSeverity("none");
    setNutrientUlNote(null);
    setNutrientPlannedPercent(0);
    setTopProducts([]);
  };

  // ---- Аппаратная кнопка "Назад" (Android): сначала закрываем открытое окно ----
  useBackHandler(() => { setIsCalendarOpen(false); return true; }, isCalendarOpen);
  useBackHandler(() => { handleEditClose(); return true; }, isEditSheetOpen);
  useBackHandler(() => { handleDeleteClose(); return true; }, isDeleteConfirmOpen);
  useBackHandler(() => { handlePlanConfirmNo(); return true; }, isPlanConfirmOpen);
  useBackHandler(() => { handleNutrientClose(); return true; }, isNutrientSheetOpen);
  useBackHandler(() => { setPlanner(null); return true; }, planner !== null);

  return (
    <div className={styles["main-layout"]}>
      <div className={styles["header"]}>
        {decor?.diaryTop && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element -- data:-URL из пакета, svg через <img> безопасен */}
            <img
              src={decor.diaryTop.image}
              alt=""
              aria-hidden="true"
              className={`${styles["decor-top"]} ${decor.diaryTop.imageDark ? styles["decor-top--light"] : ""}`}
            />
            {decor.diaryTop.imageDark && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={decor.diaryTop.imageDark} alt="" aria-hidden="true" className={`${styles["decor-top"]} ${styles["decor-top--dark"]}`} />
            )}
          </>
        )}
        <div className={styles["header-row"]}>
          <h1 className={styles["page-title"]}>{t("title")}</h1>
          <button
            type="button"
            className={styles["header-date-btn"]}
            aria-expanded={isCalendarOpen}
            onClick={() => {
              if (!isCalendarOpen) track(AnalyticsEvent.CalendarOpen);
              setIsCalendarOpen((v) => !v);
            }}
          >
            <span className={styles["header-date-text"]}>
              {format(selectedDate, "d, MMM yyyy", { locale: dateFnsLocale })}
            </span>
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <rect x="3" y="5" width="18" height="16" rx="3" stroke="currentColor" strokeWidth="1.8" />
              <path d="M3 9.5H21" stroke="currentColor" strokeWidth="1.8" />
              <path d="M8 3V6.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              <path d="M16 3V6.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {/* Collapsible calendar panel — opens when the date button is clicked, closes on Close/date pick */}
        {isCalendarOpen && (
          <div className={styles["calendar-overlay"]}>
            <div className={styles["calendar"]}>
              <div className={styles["calendar-header"]}>
                <span className={styles["calendar-month-label"]}>
                  {format(viewMonth, "LLLL yyyy", { locale: dateFnsLocale })}
                </span>
                <div className={styles["calendar-nav"]}>
                  <button type="button" aria-label="Previous month" className={styles["calendar-nav-btn"]} onClick={goPrevMonth}>
                    <Image src="/food-diary/chevron-left.svg" alt="" width={20} height={20} />
                  </button>
                  <button type="button" aria-label="Next month" className={styles["calendar-nav-btn"]} onClick={goNextMonth}>
                    <Image src="/food-diary/chevron-right.svg" alt="" width={20} height={20} />
                  </button>
                </div>
              </div>

              <div className={styles["calendar-weekdays"]}>
                {WEEKDAYS.map((wd) => (
                  <span key={wd} className={styles["calendar-weekday"]}>{t(`weekdays.${wd}`)}</span>
                ))}
              </div>

              <div className={styles["calendar-grid"]}>
                {weeks.map((week, i) => (
                  <div key={i} className={styles["calendar-row"]}>
                    {week.map((date) => {
                      const inMonth = isSameMonth(date, viewMonth);
                      const todayFlag = isToday(date);
                      const selected = isSameDay(date, selectedDate);
                      const tone = getDayTone(date);

                      return (
                        <button
                          type="button"
                          key={date.toISOString()}
                          onClick={() => handleSelectDate(date)}
                          disabled={!inMonth}
                          aria-current={selected ? "date" : undefined}
                          className={[
                            styles["calendar-day"],
                            !inMonth ? styles["calendar-day--outside"] : "",
                            todayFlag ? styles["calendar-day--today"] : "",
                            selected && !todayFlag ? styles["calendar-day--selected"] : "",
                            styles[`calendar-day--${tone}`],
                            inMonth && hasPlanMark(date) ? styles["calendar-day--has-plan"] : "",
                          ].join(" ")}
                        >
                          {format(date, "d")}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>

            <button
              type="button"
              className={styles["calendar-close-btn"]}
              onClick={() => setIsCalendarOpen(false)}
            >
              {tt("close", "Close")}
            </button>
          </div>
        )}
      </div>

      <div className={styles["content-container"]}>
        <div className={styles["content"]}>

          <DayStrip
            today={today}
            selected={selectedDate}
            marks={dayMarks}
            profile={profile}
            version={profileReady ? `${diaryRevision}|${catalogVersion}|${customVersion}` : null}
            onSelect={handleSelectDate}
          />

          {/* Today's / selected day intake */}
          <div className={styles["intake-title"]}>
            <h2>
              {isToday(selectedDate)
                ? t("todaysIntake")
                : isFutureDay
                  ? t(selectedStr === tomorrowStr ? "planTomorrowTitle" : "planDayTitle")
                  : t("intake")}
            </h2>
            {!isFutureDay && <p className={styles["intake-count"]}>{entriesCountLabel}</p>}
            {/* В ленте видно по три дня вокруг выбранного: дальше «сегодня» уже за краем */}
            {Math.abs(differenceInCalendarDays(selectedDate, today)) > 3 && (
              <button type="button" className={styles["link-btn"]} onClick={() => handleSelectDate(today)}>
                {t("backToToday")}
              </button>
            )}
          </div>
          

          

          {isFutureDay && canPlanDay && (
            <PlanDayView
              key={selectedStr}
              date={selectedStr}
              entries={entryList}
              loaded={loadedDate === selectedStr}
              goalKcal={dailyValueData.caloriesGoal}
              onAdd={(meal) => openAddFoodForPlan(selectedStr, meal)}
              onEdit={handleEntryClick}
              onRemove={handlePlanRemove}
              onClear={handlePlanClear}
              onShop={() => setIsShopping(true)}
              onRepeat={() =>
                setPlanner({
                  startDate: format(addDays(selectedDate, 1), "yyyy-MM-dd"),
                  sourceDate: selectedStr,
                })
              }
              onPlanMore={() => setPlanner({ startDate: selectedStr })}
              onSaved={handlePlanSaved}
            />
          )}

          {isFutureDay && !canPlanDay && (
            <p className={styles["intake-empty"]}>{t("planHorizonHint", { days: PLAN_HORIZON_DAYS })}</p>
          )}

          {!isFutureDay && (
          <div className={styles["intake-list"]}>
            {/* Meal tabs: All / Breakfast / Lunch / Dinner / Snacks */}
            <div className={styles["meal-tabs"]}>
              {MEAL_TABS.map(({ key, icon }) => (
                <button
                  type="button"
                  key={key}
                  className={[
                    styles["meal-tab"],
                    selectedMeal === key ? styles["meal-tab--selected"] : "",
                  ].join(" ")}
                  aria-pressed={selectedMeal === key}
                  onClick={() => {
                    if (key !== selectedMeal) track(AnalyticsEvent.MealTabSelect, { meal_type: key });
                    setSelectedMeal(key);
                  }}
                >
                  <Image src={icon} alt="" width={50} height={50} className={styles["meal-tab-icon"]} />
                  <span className={styles["meal-tab-label"]}>{mealLabel(key)}</span>
                </button>
              ))}
            </div>
            {visibleConsumed.length > 0 && (
              <p className={styles["intake-section-label"]}>
                {tt("consumedSectionTitle", "Consumed")}
              </p>
            )}
            {visibleConsumed.map((entry) => (
              <div
                key={entry.id}
                className={styles["intake-item"]}
                onClick={() => handleEntryClick(entry)}
                role={isToday(selectedDate) ? "button" : undefined}
                style={isToday(selectedDate) ? { cursor: "pointer" } : undefined}
              >
                <div className={styles["intake-item-left"]}>
                  <Image src={entry.emoji} alt="" width={32} height={32} />
                  <div className={styles["intake-label"]}>
                    <div className={styles["intake-name-wrap"]}>
                      <span className={styles["intake-name"]}>{entry.label}</span>
                      
                    </div>
                    <div className={styles["intake-params"]}>
                      {(selectedMeal === "all" || entry.fromPlan) && (
                        <span className={styles["intake-meal-row"]}>
                          {selectedMeal === "all" && (
                            <span className={styles["intake-meal"]}>{mealLabel(entry.meal)}</span>
                          )}
                          {entry.fromPlan && (
                            <span className={styles["intake-plan-tag"]}>
                              {tt("fromYourDailyPlan", "from your daily plan")}
                            </span>
                          )}
                        </span>
                      )}
                      <span className={styles["intake-amount"]}>
                        {entry.amount}/{entry.calories}{tt("kcalUnit", "kcal")}
                      </span>
                    </div>
                  </div>
                </div>
                {isToday(selectedDate) && (
                  <div className={styles["intake-actions"]}>
                    <button
                      type="button"
                      aria-label={`Remove ${entry.label}`}
                      className={styles["intake-remove-btn"]}
                      onClick={(e) => {
                        e.stopPropagation(); // не открывать окно редактирования при клике по корзине
                        handleTrashClick(entry);
                      }}
                    >
                      <Image src="/food-diary/trash.svg" alt="" width={22} height={22} />
                    </button>
                  </div>
                )}
              </div>
            ))}

            {visiblePlanned.length > 0 && (
              <p className={styles["intake-section-label"]}>
                {tt("dailyPlanTitle", "Daily Plan")}
              </p>
            )}
            {visiblePlanned.map((entry) => (
              <div
                key={entry.id}
                className={styles["intake-item"]}
                onClick={() => handleEntryClick(entry)}
                role={isToday(selectedDate) ? "button" : undefined}
                style={isToday(selectedDate) ? { cursor: "pointer" } : undefined}
              >
                <div className={styles["intake-item-left"]}>
                  <Image src={entry.emoji} alt="" width={32} height={32} />
                  
                  <div className={styles["intake-label"]}>
                    <div className={styles["intake-name-wrap"]}>
                      <span className={styles["intake-name"]}>{entry.label}</span>
                      
                    </div>
                    <div className={styles["intake-params"]}>
                      {(selectedMeal === "all" || entry.fromPlan) && (
                        <span className={styles["intake-meal-row"]}>
                          {selectedMeal === "all" && (
                            <span className={styles["intake-meal"]}>{mealLabel(entry.meal)}</span>
                          )}
                          {entry.fromPlan && (
                            <span className={styles["intake-plan-tag"]}>
                              {tt("fromYourDailyPlan", "from your daily plan")}
                            </span>
                          )}
                        </span>
                      )}
                      <span className={styles["intake-amount"]}>
                        {entry.amount}/{entry.calories}{tt("kcalUnit", "kcal")}
                      </span>
                    </div>
                  </div>
                </div>
                {isToday(selectedDate) && (
                  <div className={styles["intake-actions"]}>
                    <button
                      type="button"
                      aria-label={`Remove ${entry.label}`}
                      className={styles["intake-remove-btn"]}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleTrashClick(entry);
                      }}
                    >
                      <Image src="/food-diary/trash.svg" alt="" width={22} height={22} />
                    </button>
                    <button
                      type="button"
                      aria-label={`Mark ${entry.label} as consumed`}
                      className={styles["intake-check-btn"]}
                      onClick={(e) => {
                        e.stopPropagation(); // открыть подтверждение, а не окно редактирования
                        handlePlanCheckClick(entry);
                      }}
                    >
                      ✓
                    </button>
                  </div>
                )}
              </div>
            ))}

            {visibleConsumed.length === 0 && visiblePlanned.length === 0 && (
              <p className={styles["intake-empty"]}>{t("noEntries")}</p>
            )}
            
            {isToday(selectedDate) && (
              <div className={styles["add-row"]}>
                <button
                  type="button"
                  className={styles["add-button"]}
                  onClick={openAddFood}
                >
                  {addButtonLabel}
                </button>
                {openVoice && (
                  <button type="button" className={styles["voice-again"]} onClick={openVoice} aria-label={t("voiceTitle")}>
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
                      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                    </svg>
                  </button>
                )}
              </div>
            )}

            {/* Удачный день можно взять за основу плана */}
            {entryList.length > 0 && loadedDate === selectedStr && (
              <button
                type="button"
                className={styles["link-btn"]}
                onClick={() => setPlanner({ startDate: tomorrowStr, sourceDate: selectedStr })}
              >
                {t("repeatDay")}
              </button>
            )}
          </div>
          )}

          {isToday(selectedDate) && loadedDate === todayStr && (
            <FoodTipCard version={allConsumedEntries.map((e) => `${e.id}:${e.amount}`).join()} />
          )}

          {isToday(selectedDate) && (
            <TomorrowCard
              today={today}
              version={diaryVersion}
              onOpenDay={handleSelectDate}
              onPlan={() => setPlanner({ startDate: tomorrowStr })}
              onShop={() => setIsShopping(true)}
            />
          )}

          {!isFutureDay && (
          <WaterModule
            amountMl={waterMl}
            goalMl={waterGoalMl}
            editable={isToday(selectedDate)}
            onChange={changeWater}
          />
          )}

          <DailyValueModule {...dailyValueData} onNutrientClick={handleNutrientClick} />
        </div>
      </div>

      {isShopping && <ShoppingList onClose={() => setIsShopping(false)} />}

      {/* Редактирование количества уже добавленной записи */}
      <QuantitySheet
        open={isEditSheetOpen}
        product={editingEntry ? productMap.get(editingEntry.productId) ?? null : null}
        mode="edit"
        initialGrams={editingEntry?.grams}
        onClose={handleEditClose}
        onAdd={handleEditSave}
        userProfile={profile}
      />

      {/* Подтверждение удаления записи */}
      <DeleteConfirmSheet
        open={isDeleteConfirmOpen}
        entry={
          deletingEntry
            ? {
                emoji: deletingEntry.emoji,
                label: deletingEntry.label,
                amount: deletingEntry.amount,
              }
            : null
        }
        onClose={handleDeleteClose}
        onConfirm={handleDeleteConfirm}
      />

      {/* Подтверждение запланированного приёма пищи (чекбокс в Daily Plan) */}
      {isPlanConfirmOpen && confirmingPlanEntry && (
        <BodyPortal>
          <div className={styles["plan-confirm-overlay"]} onClick={handlePlanConfirmNo}>
            <div className={styles["plan-confirm-sheet"]} onClick={(e) => e.stopPropagation()}>
              <div className={styles["plan-confirm-product"]}>
                <Image src={confirmingPlanEntry.emoji} alt="" width={40} height={40} />
                <span>
                  {confirmingPlanEntry.label} - {confirmingPlanEntry.amount}
                </span>
              </div>
              <p className={styles["plan-confirm-title"]}>
                {tt("confirmPlannedMealTitle", "Have you consumed this planned meal?")}
              </p>
              <div className={styles["plan-confirm-actions"]}>
                <button type="button" className={styles["plan-confirm-no"]} onClick={handlePlanConfirmNo}>
                  {tt("no", "No")}
                </button>
                <button
                  type="button"
                  className={styles["plan-confirm-yes"]}
                  onClick={() => handlePlanConfirmYes(false)}
                >
                  {tt("yes", "Yes")}
                </button>
              </div>
              {sameMealPlanned.length > 1 && (
                <button
                  type="button"
                  className={styles["link-btn"]}
                  onClick={() => handlePlanConfirmYes(true)}
                >
                  {t("confirmWholeMeal", {
                    meal: mealLabel(confirmingPlanEntry.meal),
                    count: sameMealPlanned.length,
                  })}
                </button>
              )}
            </div>
          </div>
        </BodyPortal>
      )}

      {planner && (
        <PlanSheet
          startDate={planner.startDate}
          sourceDate={planner.sourceDate}
          onClose={() => setPlanner(null)}
          onSaved={handlePlanSaved}
        />
      )}

      {undo && (
        <BodyPortal>
          <div className={styles["undo-bar"]} role="status">
            <span className={styles["undo-text"]}>{undo.text}</span>
            <button type="button" className={styles["undo-btn"]} onClick={handleUndo}>
              {t("undo")}
            </button>
          </div>
        </BodyPortal>
      )}

      {/* Разбивка нутриента по продуктам (клик по кольцу/бару в DailyValueModule) */}
      <NutrientDetailSheet
        open={isNutrientSheetOpen}
        onClose={handleNutrientClose}
        info={nutrientInfo}
        percent={nutrientPercent}
        plannedPercent={nutrientPlannedPercent}
        rows={nutrientRows}
        plannedRows={nutrientPlannedRows}
        loading={nutrientLoading}
        recommendedLabel={nutrientRecommendedLabel}
        ulLabel={nutrientUlLabel}
        ulPercent={nutrientUlPercent}
        consumedLabel={nutrientConsumedLabel}
        ulSeverity={nutrientUlSeverity}
        ulNote={nutrientUlNote}
        topProducts={topProducts}
        topProductsLoading={topProductsLoading}
      />

    </div>
    
  );
};

export default FoodDiaryClient;