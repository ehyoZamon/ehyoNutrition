// components/food-diary/mealPlanner.tsx
// Планирование на будущие дни:
//   DayStrip     — лента дней над дневником (месяц назад … две недели вперёд) с
//                  линией: сколько суточной нормы закрыто в каждый день;
//   TomorrowCard — на сегодняшнем дне: что запланировано на завтра;
//   PlanDayView  — экран будущего дня: сумма калорий и карточки приёмов пищи;
//   PlanSheet    — «Составить план»: дни -> меню из своих продуктов или готовый
//                  вариант («как обычно», «как вчера») -> запись всего разом.
// Данные и правила — в lib/mealPlan.ts, стили — в foodDiary.module.css.
"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import dynamic from "next/dynamic";
import { useLocale, useTranslations } from "next-intl";
import { addDays, format } from "date-fns";
import { ru, enUS } from "date-fns/locale";
import BodyPortal from "@/components/BodyPortal";
import { useAddFood } from "@/components/food-diary/addFoodProvider";
import type { DiaryProduct } from "@/components/food-diary/addFoodSheet";
import { computeDayScores, type DayScore } from "@/lib/micronutrientStats";
import type { UserProfile } from "@/lib/userProfile";
import { useBackHandler } from "@/lib/backHandler";
import styles from "@/app/food-diary/foodDiary.module.css";
import {
  PLAN_HORIZON_DAYS,
  PLAN_MEALS,
  buildCopyDraft,
  buildUsualDraft,
  getMealPlan,
  loadBusyMeals,
  loadDayFoods,
  loadUsualMeals,
  savePlanDraft,
  withoutBusyMeals,
  type BusyMeals,
  type DayFood,
  type PlanDraftItem,
  type PlanMeal,
  type PlanSnapshot,
  type UsualMeals,
} from "@/lib/mealPlan";

const QuantitySheet = dynamic(() => import("@/components/food-diary/quantitySheet"), { ssr: false });

const ymd = (d: Date) => format(d, "yyyy-MM-dd");
const toDate = (key: string) => new Date(`${key}T00:00:00`);
const sumKcal = (items: { kcal: number }[]) => items.reduce((sum, i) => sum + i.kcal, 0);

const MEAL_ICONS: Record<PlanMeal, string> = {
  breakfast: "/food-diary/breakfast.svg",
  lunch: "/food-diary/lunch.svg",
  dinner: "/food-diary/dinner.svg",
  snacks: "/food-diary/snacks.svg",
};

const useDateLocale = () => (useLocale() === "ru" ? ru : enUS);

// ---------------------------------------------------------------------------
// Лента дней
// ---------------------------------------------------------------------------
const STRIP_DAYS_BACK = 30;

/** Какие даты показывает лента (дневнику нужно, чтобы загрузить для них отметки). */
export function stripRange(today: Date, selected: Date): { from: Date; to: Date } {
  const back = addDays(today, -STRIP_DAYS_BACK);
  const ahead = addDays(today, PLAN_HORIZON_DAYS - 1);
  const from = addDays(selected, -3);
  const to = addDays(selected, 3);
  return { from: from < back ? from : back, to: to > ahead ? to : ahead };
}

/** Высота точки в области графика: 0 % — у нижнего края, 100 % — у верхнего. */
const chartY = (percent: number) => 100 - Math.min(100, Math.max(0, percent));

/**
 * Отрезки линии между соседними точками. Сплошная — только между съеденными
 * днями подряд. Пунктир — всё, что ещё не факт: сегодня (день не закончен),
 * план и пропуски, где записей не было.
 * x — номер дня (точка в середине колонки), y — проценты.
 */
function chartSegments(days: string[], scores: Map<string, DayScore>, todayKey: string) {
  const points = days.flatMap((key, i) => {
    const score = scores.get(key);
    return score ? [{ key, i, x: i + 0.5, y: chartY(score.percent), planned: score.planned }] : [];
  });
  return points.slice(1).map((b, n) => {
    const a = points[n];
    const bend = (b.x - a.x) / 2;
    return {
      key: b.key,
      line: `M${a.x} ${a.y}C${a.x + bend} ${a.y} ${b.x - bend} ${b.y} ${b.x} ${b.y}`,
      solid: b.i - a.i === 1 && b.key < todayKey,
      future: b.planned,
      area: `L${b.x} 100L${a.x} 100Z`,
    };
  });
}

// Линия остаётся на месте при возврате в дневник, пока пересчитываются новые точки
let keptScores: Map<string, DayScore> | null = null;

export function DayStrip({
  today,
  selected,
  marks,
  profile,
  version,
  onSelect,
}: {
  today: Date;
  selected: Date;
  profile: UserProfile | null;
  /** Меняется вместе с дневником — тогда линия пересчитывается; null — профиль ещё читается */
  version: string | null;
  marks: { consumed: Set<string>; planned: Set<string> };
  onSelect: (date: Date) => void;
}) {
  const t = useTranslations("FoodDiary");
  const dateLocale = useDateLocale();
  const listRef = useRef<HTMLDivElement>(null);
  const selectedKey = ymd(selected);
  const todayKey = ymd(today);

  // Для далёкой даты из календаря показываем только её окрестность, а не все дни до сегодня
  const days = useMemo(() => {
    const range = stripRange(today, selected);
    const far = Math.abs(selected.getTime() - today.getTime()) > 40 * 86_400_000;
    const from = far ? addDays(selected, -7) : range.from;
    const to = far ? addDays(selected, 7) : range.to;
    const list: string[] = [];
    for (let d = from; ymd(d) <= ymd(to); d = addDays(d, 1)) list.push(ymd(d));
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- пересчёт только при смене даты
  }, [todayKey, selectedKey]);

  // null — ещё считается (место под график держим, чтобы дневник не прыгал)
  const [scores, setScores] = useState<Map<string, DayScore> | null>(() => keptScores);
  const from = days[0];
  const to = days[days.length - 1];
  useEffect(() => {
    if (version === null) return;
    let cancelled = false;
    computeDayScores(from, to, profile)
      .then((map) => {
        keptScores = map;
        if (!cancelled) setScores(map);
      })
      .catch((e) => {
        console.error("Не удалось посчитать оценки дней:", e);
        if (!cancelled) setScores((prev) => prev ?? new Map());
      });
    return () => {
      cancelled = true;
    };
  }, [from, to, profile, version]);

  const segments = useMemo(
    () => (scores ? chartSegments(days, scores, todayKey) : []),
    [days, scores, todayKey]
  );
  const showChart = scores === null || scores.size > 0;
  const selectedScore = scores?.get(selectedKey);

  // Выбранный день — по центру ленты
  const firstScroll = useRef(true);
  useEffect(() => {
    const list = listRef.current;
    const chip = list?.querySelector<HTMLElement>(`[data-day="${selectedKey}"]`);
    if (!list || !chip) return;
    list.scrollTo({
      left: chip.offsetLeft - (list.clientWidth - chip.offsetWidth) / 2,
      behavior: firstScroll.current ? "auto" : "smooth",
    });
    firstScroll.current = false;
  }, [selectedKey, days]);

  return (
    <div className={styles["day-strip-wrap"]}>
      <div className={styles["day-strip"]} ref={listRef}>
        {segments.length > 0 && (
          <svg
            className={styles["day-chart"]}
            style={{ width: `${(days.length * 100) / 7}%` }}
            viewBox={`0 0 ${days.length} 100`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="day-chart-fade" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="100">
                <stop offset="0" className={styles["day-chart-fade-stop"]} stopOpacity="0.4" />
                <stop offset="1" className={styles["day-chart-fade-stop"]} stopOpacity="0" />
              </linearGradient>
            </defs>
            {segments.map((s) => (
              <g key={s.key} className={s.future ? styles["day-chart-plan"] : undefined}>
                {s.solid && <path d={s.line + s.area} className={styles["day-chart-area"]} />}
                <path d={s.line} className={s.solid ? styles["day-chart-line"] : styles["day-chart-dash"]} />
              </g>
            ))}
          </svg>
        )}
        {days.map((key) => {
          const date = toDate(key);
          const score = scores?.get(key);
          const isSelected = key === selectedKey;
          return (
            <button
              type="button"
              key={key}
              data-day={key}
              aria-current={isSelected ? "date" : undefined}
              aria-label={[
                format(date, "EEEE, d MMMM", { locale: dateLocale }),
                score && t(score.planned ? "scorePlan" : "score", { percent: score.percent }),
                marks.planned.has(key) && key >= todayKey && t("dayHasPlan"),
              ]
                .filter(Boolean)
                .join(", ")}
              className={`${styles["day-col"]} ${isSelected ? styles["day-col--selected"] : ""}`}
              onClick={() => onSelect(date)}
            >
              {showChart && (
                <span className={styles["day-plot"]}>
                  {score && (
                    <span
                      className={`${styles["day-point"]} ${score.planned ? styles["day-point--plan"] : ""}`}
                      style={{ top: `${chartY(score.percent)}%` }}
                    >
                      <span className={styles["day-point-label"]}>{score.percent}%</span>
                    </span>
                  )}
                </span>
              )}
              <span
                className={[
                  styles["day-chip"],
                  isSelected ? styles["day-chip--selected"] : "",
                  key === todayKey ? styles["day-chip--today"] : "",
                ].join(" ")}
              >
                <span className={styles["day-chip-weekday"]}>
                  {key === todayKey ? t("todayShort") : format(date, "EEEEEE", { locale: dateLocale })}
                </span>
                <span className={styles["day-chip-num"]}>{format(date, "d")}</span>
              </span>
            </button>
          );
        })}
      </div>
      {/* Подпись объясняет, что за проценты на линии, на примере выбранного дня */}
      {showChart && (
        <p className={styles["day-strip-note"]}>
          {!scores
            ? ""
            : !selectedScore
              ? t("scoreNone")
              : selectedScore.withPlan
                ? t("scoreWithPlan", { percent: selectedScore.percent, plan: selectedScore.withPlan })
                : t(selectedScore.planned ? "scorePlan" : "score", { percent: selectedScore.percent })}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Карточка «Завтра» на сегодняшнем дне
// ---------------------------------------------------------------------------
export function TomorrowCard({
  today,
  version,
  onOpenDay,
  onPlan,
  onShop,
}: {
  today: Date;
  /** меняется при любом изменении дневника */
  version: number;
  onOpenDay: (date: Date) => void;
  onPlan: () => void;
  onShop: () => void;
}) {
  const t = useTranslations("FoodDiary");
  const locale = useLocale();
  const [plan, setPlan] = useState<{ count: number; kcal: number; any: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const key = ymd(addDays(today, 1));
    getMealPlan(ymd(today), ymd(addDays(today, PLAN_HORIZON_DAYS - 1)), locale)
      .then((days) => {
        if (cancelled) return;
        const day = days.find((d) => d.date === key);
        setPlan({ count: day?.items.length ?? 0, kcal: day?.kcal ?? 0, any: days.some((d) => d.items.length > 0) });
      })
      .catch((e) => console.error("Не удалось загрузить план на завтра:", e));
    return () => {
      cancelled = true;
    };
  }, [today, version, locale]);

  if (!plan) return null;

  return (
    <div className={styles["tomorrow-card"]}>
      <button
        type="button"
        className={styles["tomorrow-main"]}
        onClick={() => onOpenDay(addDays(today, 1))}
      >
        <span className={styles["tomorrow-title"]}>{t("tomorrow")}</span>
        <span className={styles["tomorrow-text"]}>
          {plan.count > 0
            ? `${t("dishCount", { count: plan.count })} · ${plan.kcal} ${t("kcalUnit")}`
            : t("nothingPlanned")}
        </span>
      </button>
      <button type="button" className={styles["soft-btn"]} onClick={onPlan}>
        {t("makePlan")}
      </button>
      {plan.any && (
        <button type="button" className={`${styles["link-btn"]} ${styles["tomorrow-shop"]}`} onClick={onShop}>
          {t("shopTitle")}
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Источники для автозаполнения: «как обычно», «как вчера»…
// ---------------------------------------------------------------------------
type FillSource =
  | { key: "usual"; usual: UsualMeals }
  | { key: string; date: string; foods: DayFood[] };

const buildDraft = (source: FillSource, dates: string[], shift: number): PlanDraftItem[] =>
  "usual" in source
    ? buildUsualDraft(source.usual, dates, shift)
    : buildCopyDraft(source.foods, dates);

/** null — ещё загружается. Пустые источники (нечего повторять) не возвращаются. */
function useFillSources(dayKeys: string): FillSource[] | null {
  const locale = useLocale();
  const [sources, setSources] = useState<FillSource[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const dates = Array.from(new Set(dayKeys.split(",").filter(Boolean)));
      const [usual, ...days] = await Promise.all([
        loadUsualMeals(locale),
        ...dates.map((date) => loadDayFoods(date, locale)),
      ]);
      const list: FillSource[] = [];
      if (PLAN_MEALS.some((m) => usual.variants[m].length > 0)) list.push({ key: "usual", usual });
      days.forEach((foods, i) => {
        if (foods.length > 0) list.push({ key: dates[i], date: dates[i], foods });
      });
      if (!cancelled) setSources(list);
    };
    load().catch((e) => {
      console.error("Не удалось подобрать варианты плана:", e);
      if (!cancelled) setSources([]);
    });
    return () => {
      cancelled = true;
    };
  }, [dayKeys, locale]);

  return sources;
}

function useSourceTexts() {
  const t = useTranslations("FoodDiary");
  const dateLocale = useDateLocale();
  return (source: FillSource): { title: string; hint: string } => {
    if ("usual" in source) {
      return { title: t("fillUsual"), hint: t("fillUsualHint", { count: source.usual.loggedDays }) };
    }
    const now = new Date();
    const title =
      source.date === ymd(now)
        ? t("fillToday")
        : source.date === ymd(addDays(now, -1))
          ? t("fillYesterday")
          : t("fillDay", { date: format(toDate(source.date), "EEEEEE, d MMMM", { locale: dateLocale }) });
    const names = Array.from(new Set(source.foods.map((f) => f.food.name)));
    const kcal = Math.round(source.foods.reduce((s, f) => s + (f.food.kcalPer100 * f.grams) / 100, 0));
    return { title, hint: `${kcal} ${t("kcalUnit")} · ${names.join(", ")}` };
  };
}

// ---------------------------------------------------------------------------
// Карточка приёма пищи: вся шапка — кнопка «добавить», ниже блюда
// ---------------------------------------------------------------------------
type CardDish = {
  key: string;
  image: string;
  name: string;
  amount: string;
  kcal: number;
  onEdit: () => void;
  onRemove: () => void;
};

function MealCard({
  meal,
  dishes,
  note,
  onAdd,
}: {
  meal: PlanMeal;
  dishes: CardDish[];
  /** Мелкая пометка под названием («уже есть в плане») */
  note?: string;
  onAdd: () => void;
}) {
  const t = useTranslations("FoodDiary");
  const kcal = sumKcal(dishes);
  return (
    <section className={styles["meal-card"]}>
      <button type="button" className={styles["meal-card-head"]} onClick={onAdd}>
        <Image src={MEAL_ICONS[meal]} alt="" width={28} height={28} className={styles["meal-tab-icon"]} />
        <span className={styles["meal-card-name"]}>
          {t(`meals.${meal}`)}
          {note && <span className={styles["meal-card-note"]}>{note}</span>}
        </span>
        {kcal > 0 && (
          <span className={styles["meal-card-kcal"]}>
            {kcal} {t("kcalUnit")}
          </span>
        )}
        <span className={styles["meal-card-add"]} aria-label={t("addBtn")}>
          <PlusIcon />
        </span>
      </button>
      {dishes.map((dish) => (
        <div key={dish.key} className={styles["meal-dish"]}>
          <button type="button" className={styles["meal-dish-main"]} onClick={dish.onEdit}>
            <Image src={dish.image} alt="" width={32} height={32} />
            <span className={styles["meal-dish-name"]}>{dish.name}</span>
            <span className={styles["meal-dish-amount"]}>
              {dish.amount}
              <br />
              {dish.kcal} {t("kcalUnit")}
            </span>
          </button>
          <button
            type="button"
            className={styles["icon-btn"]}
            aria-label={`${t("delete")}: ${dish.name}`}
            onClick={dish.onRemove}
          >
            <CrossIcon />
          </button>
        </div>
      ))}
    </section>
  );
}

const PlusIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M8 2.5v11M2.5 8h11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  </svg>
);

// ---------------------------------------------------------------------------
// Экран будущего дня
// ---------------------------------------------------------------------------
export type PlannedDish = {
  id: number;
  emoji: string;
  label: string;
  amount: string;
  meal: string;
  calories: number;
};

export function PlanDayView<T extends PlannedDish>({
  date,
  entries,
  loaded,
  goalKcal,
  onAdd,
  onEdit,
  onRemove,
  onClear,
  onRepeat,
  onShop,
  onPlanMore,
  onSaved,
}: {
  date: string;
  entries: T[];
  /** false, пока блюда выбранного дня не прочитаны — чтобы не мелькало «Пока пусто» */
  loaded: boolean;
  goalKcal?: number;
  onAdd: (meal: PlanMeal) => void;
  onEdit: (entry: T) => void;
  onRemove: (entry: T) => void;
  onClear: () => void;
  onRepeat: () => void;
  onShop: () => void;
  onPlanMore: () => void;
  onSaved: (snapshot: PlanSnapshot, days: number) => void;
}) {
  const t = useTranslations("FoodDiary");
  const sources = useFillSources(ymd(addDays(new Date(), -1)));
  const sourceTexts = useSourceTexts();
  const [busy, setBusy] = useState(false);

  const total = entries.reduce((sum, e) => sum + e.calories, 0);
  const isEmpty = entries.length === 0;

  // Одно касание — и день заполнен; если не то, внизу есть «Отменить»
  const fill = async (source: FillSource) => {
    if (busy) return;
    setBusy(true);
    try {
      onSaved(await savePlanDraft(buildDraft(source, [date], 0), true), 1);
    } catch (e) {
      console.error("Не удалось заполнить день:", e);
    } finally {
      setBusy(false);
    }
  };

  if (!loaded) return <div className={styles["plan-loading"]} />;

  return (
    <div className={styles["plan-day"]}>
      {isEmpty ? (
        <div className={styles["plan-empty"]}>
          <p className={styles["plan-empty-title"]}>{t("planEmptyTitle")}</p>
          {sources && sources.length === 0 && (
            <p className={styles["plan-empty-text"]}>{t("planEmptyNoHistory")}</p>
          )}
          {sources?.map((source) => {
            const { title, hint } = sourceTexts(source);
            return (
              <button
                type="button"
                key={source.key}
                className={styles["fill-option"]}
                disabled={busy}
                onClick={() => fill(source)}
              >
                <span className={styles["fill-text"]}>
                  <span className={styles["fill-title"]}>{title}</span>
                  <span className={styles["fill-hint"]}>{hint}</span>
                </span>
                <span className={styles["fill-action"]}>{t("fillAction")}</span>
              </button>
            );
          })}
          <button type="button" className={styles["link-btn"]} onClick={onPlanMore}>
            {t("planSeveralDays")}
          </button>
        </div>
      ) : (
        <div className={styles["plan-summary"]}>
          <div className={styles["plan-summary-row"]}>
            <span className={styles["plan-summary-kcal"]}>
              {total} {t("kcalUnit")}
            </span>
            {goalKcal ? (
              <span className={styles["plan-summary-goal"]}>{t("ofGoal", { goal: goalKcal })}</span>
            ) : null}
          </div>
          {goalKcal ? (
            <div className={styles["plan-bar"]}>
              <div
                className={styles["plan-bar-fill"]}
                style={{ width: `${Math.min(100, (total / goalKcal) * 100)}%` }}
              />
            </div>
          ) : null}
          <div className={styles["plan-summary-actions"]}>
            <button type="button" className={styles["link-btn"]} onClick={onShop}>
              {t("shopTitle")}
            </button>
            <button type="button" className={styles["link-btn"]} onClick={onRepeat}>
              {t("repeatDay")}
            </button>
            <button
              type="button"
              className={`${styles["link-btn"]} ${styles["link-btn--danger"]}`}
              onClick={onClear}
            >
              {t("clear")}
            </button>
          </div>
        </div>
      )}

      {PLAN_MEALS.map((meal) => {
        // «Другое» в плане бывает только у старых записей — показываем в перекусах
        const dishes = entries.filter(
          (e) => e.meal === meal || (meal === "snacks" && e.meal === "uncategorized")
        );
        return (
          <MealCard
            key={meal}
            meal={meal}
            dishes={dishes.map((e) => ({
              key: String(e.id),
              image: e.emoji,
              name: e.label,
              amount: e.amount,
              kcal: e.calories,
              onEdit: () => onEdit(e),
              onRemove: () => onRemove(e),
            }))}
            onAdd={() => onAdd(meal)}
          />
        );
      })}
    </div>
  );
}

const CrossIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
    <path d="M2.5 2.5l9 9M11.5 2.5l-9 9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);

// ---------------------------------------------------------------------------
// «Составить план»
// ---------------------------------------------------------------------------
const PRESETS = [
  { count: 1, label: "preset1Day" },
  { count: 3, label: "preset3Days" },
  { count: 7, label: "presetWeek" },
] as const;

/** Продукт, который пользователь выбрал сам (в списке продуктов). */
type OwnDish = { uid: number; meal: PlanMeal; product: DiaryProduct; grams: number };
/** Строка будущего плана; own — выбрана вручную, её количество можно менять. */
type DraftRow = PlanDraftItem & { key: string; own?: OwnDish };

const OWN = "own";

const ownRow = (date: string, dish: OwnDish): DraftRow => ({
  date,
  meal: dish.meal,
  productId: dish.product.id,
  grams: dish.grams,
  name: dish.product.name,
  image: dish.product.image,
  kcal: Math.round((dish.product.calories * dish.grams) / 100),
  key: `${date}:own:${dish.uid}`,
  own: dish,
});

export function PlanSheet({
  startDate,
  sourceDate,
  onClose,
  onSaved,
}: {
  /** С какого дня начинаются «1 день / 3 дня / Неделя» */
  startDate: string;
  /** «Повторить этот день»: сразу выбран как источник */
  sourceDate?: string;
  onClose: () => void;
  onSaved: (snapshot: PlanSnapshot, days: number) => void;
}) {
  const t = useTranslations("FoodDiary");
  const dateLocale = useDateLocale();
  const { pickFood } = useAddFood();
  const now = new Date();
  const todayKey = ymd(now);

  // Сам повторяемый день из выбора убираем
  const candidates = Array.from({ length: PLAN_HORIZON_DAYS }, (_, i) => ymd(addDays(now, i)));
  const selectable = candidates.filter((d) => d !== sourceDate);
  const preset = (count: number) => selectable.filter((d) => d >= startDate).slice(0, count);

  const [dates, setDates] = useState<string[]>(() => preset(1));
  const sources = useFillSources([sourceDate ?? "", todayKey, ymd(addDays(now, -1))].join(","));
  const sourceTexts = useSourceTexts();
  // OWN — меню из своих продуктов; иначе ключ готового варианта («как обычно», дата)
  const [mode, setMode] = useState<string>(sourceDate ?? OWN);
  const source = sources?.find((s) => s.key === mode) ?? null;

  // Своё меню: shared идёт на все выбранные дни, extra — только на свой день
  const [shared, setShared] = useState<OwnDish[]>([]);
  const [extra, setExtra] = useState<(OwnDish & { date: string })[]>([]);
  const nextUid = useRef(1);
  const [editing, setEditing] = useState<OwnDish | null>(null);

  const [shift, setShift] = useState(0);
  const [replace, setReplace] = useState(false);
  const [removed, setRemoved] = useState<Set<string>>(() => new Set());
  const [busyMeals, setBusyMeals] = useState<BusyMeals | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  useBackHandler(() => {
    setEditing(null);
    return true;
  }, editing !== null);

  useEffect(() => {
    let cancelled = false;
    loadBusyMeals()
      .then((m) => {
        if (!cancelled) setBusyMeals(m);
      })
      .catch((e) => {
        console.error("Не удалось прочитать план:", e);
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const isOwn = mode === OWN;
  const ready = busyMeals !== null && (isOwn || source !== null);
  const auto = source ? buildDraft(source, dates, shift) : [];
  const own = [
    ...(isOwn ? dates.flatMap((date) => shared.map((dish) => ownRow(date, dish))) : []),
    ...extra.filter((d) => dates.includes(d.date)).map((d) => ownRow(d.date, d)),
  ];
  const isPlanned = (date: string, meal: string) => busyMeals?.get(date)?.planned.has(meal) ?? false;
  const hasConflict = [...auto, ...own].some((i) => isPlanned(i.date, i.meal));
  // Готовый вариант не дублирует занятые приёмы пищи; выбранное вручную
  // добавляем всегда — человек сам нажал «+».
  const draft: DraftRow[] = ready
    ? [
        ...withoutBusyMeals(auto, busyMeals, replace && hasConflict).map((i) => ({
          ...i,
          key: `${i.date}:${i.meal}:${i.productId}`,
        })),
        ...own,
      ].filter((i) => !removed.has(i.key))
    : [];
  const days = dates.map((date) => ({ date, items: draft.filter((i) => i.date === date) }));
  const filledDays = days.filter((d) => d.items.length > 0).length;
  const single = dates.length === 1 ? dates[0] : null;

  const toggleDate = (date: string) =>
    setDates((prev) => (prev.includes(date) ? prev.filter((d) => d !== date) : [...prev, date].sort()));

  const shortDate = (date: string) => format(toDate(date), "EEEEEE, d MMM", { locale: dateLocale });

  // date — только на этот день; без неё — на все выбранные
  const addDish = (meal: PlanMeal, date?: string) => {
    const where = date ?? single;
    const title = `${t(`meals.${meal}`)} · ${where ? shortDate(where) : t("dayCount", { count: dates.length })}`;
    pickFood(title, (product, grams) => {
      const dish: OwnDish = { uid: nextUid.current++, meal, product, grams };
      if (date) setExtra((prev) => [...prev, { ...dish, date }]);
      else setShared((prev) => [...prev, dish]);
    });
  };

  const dropDish = (uid: number) => {
    setShared((prev) => prev.filter((d) => d.uid !== uid));
    setExtra((prev) => prev.filter((d) => d.uid !== uid));
  };

  const saveGrams = (grams: number) => {
    if (!editing) return;
    const change = <T extends OwnDish>(d: T): T => (d.uid === editing.uid ? { ...d, grams } : d);
    setShared((prev) => prev.map(change));
    setExtra((prev) => prev.map(change));
    setEditing(null);
  };

  const toCardDish = (row: DraftRow) => ({
    key: row.key,
    image: row.image,
    name: row.name,
    amount: `${Math.round(row.grams)} ${t("gramUnit")}`,
    kcal: row.kcal,
    onEdit: () => row.own && setEditing(row.own),
    onRemove: () => row.own && dropDish(row.own.uid),
  });
  // Один день — показываем его целиком; несколько — общее для всех меню
  const cardRows = single
    ? days[0].items
    : shared.map((dish) => ownRow("all", dish));

  const save = async () => {
    if (saving || draft.length === 0) return;
    setSaving(true);
    setFailed(false);
    try {
      onSaved(await savePlanDraft(draft, replace && hasConflict), filledDays);
    } catch (e) {
      console.error("Не удалось сохранить план:", e);
      setFailed(true);
      setSaving(false);
    }
  };

  const chooseMode = (key: string) => {
    setMode(key);
    setRemoved(new Set());
  };

  // Случайное касание мимо окна не должно стирать собранное меню
  const hasOwnWork = shared.length > 0 || extra.length > 0;

  return (
    <BodyPortal>
      <div
        className={`${styles["plan-confirm-overlay"]} ${styles["planner-overlay"]}`}
        onClick={hasOwnWork ? undefined : onClose}
      >
        <div className={styles["planner"]} role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
          <div className={styles["planner-head"]}>
            <h2 className={styles["planner-title"]}>{t(sourceDate ? "repeatDayTitle" : "makePlanTitle")}</h2>
            <button type="button" className={styles["icon-btn"]} aria-label={t("close")} onClick={onClose}>
              <CrossIcon />
            </button>
          </div>

          <div className={styles["planner-body"]}>
            <h3 className={styles["planner-label"]}>{t("planWhichDays")}</h3>
            <div className={styles["segments"]}>
              {PRESETS.map(({ count, label }) => {
                const target = preset(count);
                const active = target.join() === dates.join();
                return (
                  <button
                    type="button"
                    key={count}
                    aria-pressed={active}
                    className={`${styles["segment"]} ${active ? styles["segment--active"] : ""}`}
                    onClick={() => setDates(target)}
                  >
                    {t(label)}
                  </button>
                );
              })}
            </div>
            <div className={styles["plan-days-grid"]}>
              {candidates.map((key) => {
                const active = dates.includes(key);
                return (
                  <button
                    type="button"
                    key={key}
                    aria-pressed={active}
                    disabled={key === sourceDate}
                    className={`${styles["day-chip"]} ${active ? styles["day-chip--selected"] : ""}`}
                    onClick={() => toggleDate(key)}
                  >
                    <span className={styles["day-chip-weekday"]}>
                      {format(toDate(key), "EEEEEE", { locale: dateLocale })}
                    </span>
                    <span className={styles["day-chip-num"]}>{format(toDate(key), "d")}</span>
                    <span className={styles["day-chip-marks"]}>
                      {(busyMeals?.get(key)?.planned.size ?? 0) > 0 && <i className={styles["mark-planned"]} />}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Нет истории — нет и готовых вариантов: сразу собираем своё меню */}
            {sources && sources.length > 0 && (
              <>
                <h3 className={styles["planner-label"]}>{t("planFillWith")}</h3>
                <div role="radiogroup" className={styles["mode-chips"]}>
                  {[{ key: OWN, title: t("fillOwn") }, ...sources.map((s) => ({ key: s.key, title: sourceTexts(s).title }))].map(
                    ({ key, title }) => (
                      <button
                        type="button"
                        role="radio"
                        aria-checked={mode === key}
                        key={key}
                        className={`${styles["mode-chip"]} ${mode === key ? styles["mode-chip--active"] : ""}`}
                        onClick={() => chooseMode(key)}
                      >
                        {title}
                      </button>
                    )
                  )}
                </div>
              </>
            )}
            <p className={styles["mode-hint"]}>
              {isOwn
                ? t(dates.length > 1 ? "fillOwnHintMany" : "fillOwnHint")
                : source && sourceTexts(source).hint}
            </p>

            {isOwn && dates.length > 0 && (
              <div className={styles["planner-cards"]}>
                {PLAN_MEALS.map((meal) => (
                  <MealCard
                    key={meal}
                    meal={meal}
                    dishes={cardRows.filter((r) => r.meal === meal).map(toCardDish)}
                    note={dates.some((d) => isPlanned(d, meal)) ? t("alreadyPlanned") : undefined}
                    onAdd={() => addDish(meal)}
                  />
                ))}
              </div>
            )}

            {hasConflict && (
              <>
                <h3 className={styles["planner-label"]}>{t("planConflict")}</h3>
                <div className={styles["segments"]}>
                  {[false, true].map((value) => (
                    <button
                      type="button"
                      key={String(value)}
                      aria-pressed={replace === value}
                      className={`${styles["segment"]} ${replace === value ? styles["segment--active"] : ""}`}
                      onClick={() => setReplace(value)}
                    >
                      {value ? t("planReplace") : t("planFillGaps")}
                    </button>
                  ))}
                </div>
              </>
            )}

            {/* По дням: для своего меню на один день карточек выше достаточно */}
            {ready && dates.length > 0 && !(isOwn && single) && (
              <>
                <div className={styles["planner-preview-head"]}>
                  <h3 className={styles["planner-label"]}>{t(isOwn ? "planByDay" : "planPreview")}</h3>
                  {mode === "usual" && (
                    <button
                      type="button"
                      className={styles["link-btn"]}
                      onClick={() => {
                        setShift((n) => n + 1);
                        setRemoved(new Set());
                      }}
                    >
                      {t("planShuffle")}
                    </button>
                  )}
                </div>
                {days.map(({ date, items }) => (
                  <details key={date} className={styles["preview-day"]} open={single !== null || undefined}>
                    <summary className={styles["preview-summary"]}>
                      <span className={styles["preview-date"]}>
                        {format(toDate(date), "EEEEEE, d MMMM", { locale: dateLocale })}
                      </span>
                      <span className={styles["preview-kcal"]}>
                        {items.length > 0 ? `${sumKcal(items)} ${t("kcalUnit")}` : t("planDayFull")}
                      </span>
                    </summary>
                    {PLAN_MEALS.map((meal) => (
                      <div key={meal} className={styles["preview-meal"]}>
                        <button
                          type="button"
                          className={styles["preview-meal-head"]}
                          onClick={() => addDish(meal, date)}
                        >
                          {t(`meals.${meal}`)}
                          <span className={styles["preview-meal-add"]}>
                            <PlusIcon />
                          </span>
                        </button>
                        {items
                          .filter((i) => i.meal === meal)
                          .map((item) => (
                            <div key={item.key} className={styles["preview-item"]}>
                              <span className={styles["preview-item-name"]}>{item.name}</span>
                              <span className={styles["preview-item-amount"]}>
                                {Math.round(item.grams)} {t("gramUnit")} · {item.kcal} {t("kcalUnit")}
                              </span>
                              <button
                                type="button"
                                className={styles["icon-btn"]}
                                aria-label={`${t("delete")}: ${item.name}`}
                                onClick={() => setRemoved((prev) => new Set(prev).add(item.key))}
                              >
                                <CrossIcon />
                              </button>
                            </div>
                          ))}
                      </div>
                    ))}
                  </details>
                ))}
              </>
            )}
          </div>

          <div className={styles["planner-footer"]}>
            {failed && (
              <p className={styles["planner-error"]} role="alert">
                {t("planSaveError")}
              </p>
            )}
            <button
              type="button"
              className={styles["add-button"]}
              disabled={saving || draft.length === 0}
              onClick={save}
            >
              {filledDays > 0
                ? t("planSave", { count: filledDays })
                : dates.length === 0
                  ? t("planPickDay")
                  : t(isOwn ? "planPickFood" : "planNothingToAdd")}
            </button>
          </div>
        </div>
      </div>

      {/* Изменить количество выбранного продукта */}
      <QuantitySheet
        open={editing !== null}
        product={editing?.product ?? null}
        mode="edit"
        initialGrams={editing?.grams}
        onClose={() => setEditing(null)}
        onAdd={(_product, _label, grams) => saveGrams(grams)}
      />
    </BodyPortal>
  );
}
