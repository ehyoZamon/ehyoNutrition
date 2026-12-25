"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import { useLocale, useTranslations } from "next-intl";
import { format, subDays } from "date-fns";
import { ru, enUS } from "date-fns/locale";

import styles from "./statistics.module.css";
import { useAddFood } from "@/components/food-diary/addFoodProvider";
import StatsSummary, { SummaryItem } from "@/components/statistics/statsSummary";
import type { MealSlice } from "@/components/statistics/mealsBreakdown";
import moduleStyles from "@/components/statistics/statsModules.module.css";
import TopProducts, { TopProductItem } from "@/components/statistics/topProducts";
import NutrientSection, { NutrientRow } from "@/components/statistics/nutrientSection";
import { AnalyticsEvent, track } from "@/lib/analytics";

import { getDiaryEntriesInRange, groupEntriesByDate } from "@/lib/diary";
import { getUserProfile, UserProfile } from "@/lib/userProfile";
import { getTopProductsForNutrient } from "@/lib/dailyValue";
import {
  computeMicronutrientStats,
  MicronutrientStats,
  NutrientGroup,
  NutrientStat,
} from "@/lib/micronutrientStats";
import { calcWaterGoalMl, getWaterInRange } from "@/lib/water";
import {
  DayStat,
  MEAL_KEYS,
  MealKey,
  estimateDailyKcal,
  summarize,
} from "@/lib/statistics";

import CaloriesChart from "@/components/statistics/caloriesChart";
import MealsBreakdown from "@/components/statistics/mealsBreakdown";
import WaterChart from "@/components/statistics/waterChart";
import WeightCard from "@/components/statistics/weightCard";
import { useNutrientName } from "@/lib/useNutrientName";
import { avoidedFoods, loadAvoidRules } from "@/lib/assistant/memory";
import { getCatalogProductsByIds, type CatalogProduct } from "@/lib/productsIndex";
import { useCatalogVersion } from "@/lib/catalog/catalogEvents";

const RANGES = [7, 30] as const;
type Range = (typeof RANGES)[number];

const MEAL_COLORS: Record<MealKey, string> = {
  breakfast: "var(--color-orange-light)",
  lunch: "var(--color-primary)",
  dinner: "var(--color-meal-dinner, var(--color-accent))",
  snacks: "var(--color-meal-snacks, var(--color-coral-light))",
  uncategorized: "var(--color-beige)",
};

const TOP_PRODUCTS_LIMIT = 5;

// Щепоткой специи норму не закрыть — в советах их не показываем
const SEASONING = /spice|herb/i;

// Нутриенты ниже этого % попадают в "Needs attention"
const ATTENTION_THRESHOLD = 50;

type LoadedStats = {
  days: DayStat[];
  mealKcal: Record<MealKey, number>;
  topProducts: { id: number; kcal: number; grams: number; count: number }[];
};

// Последняя статистика за 7 дней: при возврате на вкладку она видна сразу,
// а пересчёт обновляет её следом.
type KeptStats = {
  key: string;
  stats: LoadedStats;
  products: Map<number, CatalogProduct>;
  profile: UserProfile | null;
  micro: MicronutrientStats | null;
  foodHints: Record<NutrientGroup, string[]>;
};
let keptStats: KeptStats | null = null;

const StatisticsClient = () => {
  const t = useTranslations("Statistics");
  // Тот же namespace, что использует dailyValueModule (названия минералов и секций)
  const tFood = useTranslations("FoodDiary");
  const locale = useLocale();
  const { diaryVersion } = useAddFood();

  const keptKey = `${format(new Date(), "yyyy-MM-dd")}|${locale}`;
  const [kept] = useState(() => (keptStats?.key === keptKey ? keptStats : null));

  const [range, setRange] = useState<Range>(7);
  const [profile, setProfile] = useState<UserProfile | null>(kept?.profile ?? null);
  const [stats, setStats] = useState<LoadedStats | null>(kept?.stats ?? null);
  const [loading, setLoading] = useState(true);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [micro, setMicro] = useState<MicronutrientStats | null>(kept?.micro ?? null);
  const [foodHints, setFoodHints] = useState<Record<NutrientGroup, string[]>>(
    () => kept?.foodHints ?? { vitamins: [], minerals: [] }
  );

  const dateLocale = locale === "ru" ? ru : enUS;

  const nutrientName = useNutrientName();
  const [report, setReport] = useState<"idle" | "making" | "empty" | "error">("idle");
  const makeReport = async () => {
    setReport("making");
    try {
      const { shareMonthReport } = await import("@/lib/report");
      const done = await shareMonthReport(locale, (slug) => nutrientName({ id: slug, slug, name: slug }));
      setReport(done ? "idle" : "empty");
    } catch (e) {
      console.error("Не удалось сделать отчёт:", e);
      setReport("error");
    }
  };

  // Продукты каталога, встречающиеся в записях периода (догружаются вместе со статистикой)
  const [productMap, setProductMap] = useState<Map<number, CatalogProduct>>(() => kept?.products ?? new Map());
  // меняется после импорта/удаления пакета продуктов — статистика пересчитывается
  const catalogVersion = useCatalogVersion();

  useEffect(() => {
    getUserProfile()
      .then(setProfile)
      .catch((e) => console.error("Не удалось загрузить профиль:", e))
      .finally(() => setProfileLoaded(true));
  }, []);

  // ---- Загрузка данных за период (страница владеет данными, модули только рисуют) ----
  // diaryVersion меняется, когда запись добавили через кнопку "Add" в навбаре.
  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      try {
        const today = new Date();
        const dates = Array.from({ length: range }, (_, i) => subDays(today, range - 1 - i));
        const keys = dates.map((d) => format(d, "yyyy-MM-dd"));

        const from = keys[0];
        const to = keys[keys.length - 1];

        // По одному запросу за весь период — записи дневника и вода — вместо
        // двух запросов на каждый день. "planned" в статистику не идёт, пока не подтверждён.
        const rows = (await getDiaryEntriesInRange(from, to)).filter(
          (row) => (row.status || "consumed") === "consumed"
        );
        const waterByDate = await getWaterInRange(from, to);
        // Только продукты, которые встречаются в периоде, — одним запросом к базе каталога
        const products = await getCatalogProductsByIds(
          locale,
          rows.map((r) => r.product_id)
        );
        const rowsByDate = groupEntriesByDate(rows);

        const mealKcal: Record<MealKey, number> = {
          breakfast: 0,
          lunch: 0,
          dinner: 0,
          snacks: 0,
          uncategorized: 0,
        };
        const productTotals = new Map<number, { kcal: number; grams: number; count: number }>();
        const days: DayStat[] = [];

        for (let i = 0; i < dates.length; i++) {
          const key = keys[i];
          let dayKcal = 0;
          let consumedCount = 0;

          for (const row of rowsByDate.get(key) ?? []) {
            const product = products.get(row.product_id);
            if (!product) continue;

            const kcal = (product.calories * row.amount) / 100;
            const meal: MealKey = MEAL_KEYS.includes(row.meal as MealKey)
              ? (row.meal as MealKey)
              : "uncategorized";

            dayKcal += kcal;
            consumedCount += 1;
            mealKcal[meal] += kcal;

            const prev = productTotals.get(row.product_id) ?? { kcal: 0, grams: 0, count: 0 };
            productTotals.set(row.product_id, {
              kcal: prev.kcal + kcal,
              grams: prev.grams + row.amount,
              count: prev.count + 1,
            });
          }

          const waterMl = waterByDate.get(key) ?? 0;

          days.push({
            date: key,
            label: format(dates[i], range === 7 ? "EEEEEE" : "d", { locale: dateLocale }),
            fullLabel: format(dates[i], "d MMMM", { locale: dateLocale }),
            kcal: Math.round(dayKcal),
            waterMl: waterMl || 0,
            logged: consumedCount > 0,
          });
        }

        const topProducts = Array.from(productTotals.entries())
          .map(([id, v]) => ({ id, ...v }))
          .sort((a, b) => b.kcal - a.kcal)
          .slice(0, TOP_PRODUCTS_LIMIT);

        if (!cancelled) {
          setProductMap(products);
          setStats({ days, mealKcal, topProducts });
        }
      } catch (e) {
        console.error("Не удалось загрузить статистику:", e);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [range, locale, dateLocale, diaryVersion, catalogVersion]);

  // ---- Витамины и минералы ----
  // Стартует после основной загрузки (stats): SQLite-соединение одно,
  // параллельные запросы в WebView лучше не смешивать.
  useEffect(() => {
    if (!stats || stats.days.length !== range || !profileLoaded) return;
    let cancelled = false;

    computeMicronutrientStats({ range, profile })
      .then((r) => {
        if (!cancelled) setMicro(r);
      })
      .catch((e) => console.error("Не удалось посчитать витамины/минералы:", e));

    return () => {
      cancelled = true;
    };
  }, [stats, range, profile, profileLoaded]);

  // Подсказки "Try ..." для самых слабых нутриентов
  useEffect(() => {
    if (!micro) return;
    let cancelled = false;
    const loc = locale === "ru" ? "ru" : "en";

    const hintsFor = async (items: NutrientStat[]): Promise<string[]> => {
      const weak = items
        .filter((i) => i.percent < ATTENTION_THRESHOLD)
        .sort((a, b) => a.percent - b.percent)
        .slice(0, 3);
      const top = await Promise.all(weak.map((w) => getTopProductsForNutrient(w.slug, loc, 12)));
      // Не советуем то, что человек просил не предлагать и что нельзя при беременности
      const foods = await getCatalogProductsByIds(loc, top.flat().map((p) => p.productId));
      const avoided = await avoidedFoods(Array.from(foods.values()), loc, await loadAvoidRules(profile));
      const lists = top.map((list) =>
        list.filter((p) => !avoided.has(p.productId) && !SEASONING.test(foods.get(p.productId)?.category ?? ""))
      );
      const names: string[] = [];
      for (let i = 0; i < 3; i++) {
        for (const list of lists) {
          const name = list[i]?.name;
          if (name && !names.includes(name) && names.length < 3) names.push(name);
        }
      }
      return names;
    };

    Promise.all([hintsFor(micro.vitamins.items), hintsFor(micro.minerals.items)])
      .then(([vitamins, minerals]) => {
        if (!cancelled) setFoodHints({ vitamins, minerals });
      })
      .catch((e) => console.warn("Подсказки по продуктам недоступны:", e));

    return () => {
      cancelled = true;
    };
  }, [micro, locale, profile]);

  useEffect(() => {
    if (!stats || stats.days.length !== 7 || !profileLoaded) return;
    keptStats = { key: keptKey, stats, products: productMap, profile, micro, foodHints };
  }, [keptKey, stats, productMap, profile, profileLoaded, micro, foodHints]);

  // ---- Производные значения для модулей ----
  const waterGoalMl = useMemo(() => {
    const goal = calcWaterGoalMl(profile);
    return typeof goal === "number" && Number.isFinite(goal) && goal > 0 ? goal : null;
  }, [profile]);

  const referenceKcal = useMemo(() => estimateDailyKcal(profile), [profile]);

  const summary = useMemo(
    () => (stats ? summarize(stats.days, waterGoalMl) : null),
    [stats, waterGoalMl]
  );

  const fmt = (n: number) => n.toLocaleString(locale);
  const tickInterval = range === 7 ? 0 : 2;
  const hasData = !!stats && stats.days.some((d) => d.logged || d.waterMl > 0);

  // Аналитика: один раз на каждый период, когда данные загружены.
  // has_data=false показывает, как часто пользователи видят пустую статистику.
  const viewedRange = useRef<Range | null>(null);
  useEffect(() => {
    if (!stats || stats.days.length !== range || viewedRange.current === range) return;
    viewedRange.current = range;
    track(AnalyticsEvent.StatsView, { range_days: range, has_data: hasData });
  }, [stats, range, hasData]);

  const summaryItems: SummaryItem[] = summary
    ? [
        {
          label: t("avgCalories"),
          value: `${fmt(summary.avgKcal)} ${t("kcalUnit")}`,
          accent: "green",
        },
        {
          label: t("loggedDays"),
          value: `${summary.loggedDays}/${range}`,
          accent: "purple",
        },
        {
          label: t("avgWater"),
          value: `${fmt(summary.avgWaterMl)} ${t("mlUnit")}`,
          accent: "blue",
        },
        ...(waterGoalMl
          ? [
              {
                label: t("waterGoalDays"),
                value: `${summary.waterGoalDays}/${range}`,
                accent: "coral" as const,
              },
            ]
          : []),
      ]
    : [];

  const mealTotal = stats ? MEAL_KEYS.reduce((sum, k) => sum + stats.mealKcal[k], 0) : 0;
  const mealSlices: MealSlice[] = stats
    ? MEAL_KEYS.filter((k) => stats.mealKcal[k] > 0).map((k) => ({
        key: k,
        label: t(`meal_${k}`),
        kcal: Math.round(stats.mealKcal[k]),
        percent: mealTotal ? Math.round((stats.mealKcal[k] / mealTotal) * 100) : 0,
        color: MEAL_COLORS[k],
      }))
    : [];

  const topItems: TopProductItem[] = stats
    ? stats.topProducts.flatMap((p) => {
        const product = productMap.get(p.id);
        if (!product) return [];
        const max = stats.topProducts[0]?.kcal || 1;
        return [
          {
            id: p.id,
            name: product.name,
            image: product.image,
            value: `${fmt(Math.round(p.kcal))} ${t("kcalUnit")}`,
            subtitle: `${p.count}× · ${fmt(Math.round(p.grams))} ${t("gramsUnit")}`,
            ratio: p.kcal / max,
          },
        ];
      })
    : [];

  // Витамины: "Vitamin"/"Витамин" + буква из dailyValueModule ("A", "B12").
  // Минералы: tFood(key), ровно как в dailyValueModule (t(m.key)).
  const nutrientLabel = (item: NutrientStat, group: NutrientGroup) => {
    if (group === "vitamins") return `${t("vitaminPrefix")} ${item.label}`;
    try {
      const value = tFood(item.key);
      return value === item.key ? item.title : value;
    } catch {
      return item.title;
    }
  };

  const renderNutrients = (group: NutrientGroup, title: string) => {
    if (!micro) return null;
    const g = micro[group];
    if (g.items.length === 0) return null;

    const weak = g.items
      .filter((i) => i.percent < ATTENTION_THRESHOLD)
      .sort((a, b) => a.percent - b.percent)
      .slice(0, 3);
    const foods = foodHints[group];

    const rows: NutrientRow[] = g.items.map((i) => ({
      key: i.key,
      label: nutrientLabel(i, group),
      percent: i.percent,
      delta: i.delta,
    }));

    return (
      <NutrientSection
        title={title}
        overallPercent={g.overall}
        overallDelta={g.overallDelta}
        trendLabel={t("vsPrevious", { days: range })}
        rows={rows}
        caption={t("basedOnDays", { logged: micro.loggedDays, total: micro.totalDays })}
        hintLabel={t("needsAttention")}
        hintNames={weak.map((i) => nutrientLabel(i, group))}
        hintTip={foods.length ? t("tryFoods", { foods: foods.join(", ") }) : null}
        allGoodLabel={t("allOnTrack")}
        showAllLabel={t("showAll")}
        showLessLabel={t("showLess")}
      />
    );
  };

  return (
    <div className={styles["main-layout"]}>
      <div className={styles["header"]}>
        <h1 className={styles["page-title"]}>{t("title")}</h1>

        <div className={styles["period-tabs"]} role="tablist">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              role="tab"
              aria-selected={range === r}
              className={`${styles["period-tab"]} ${
                range === r ? styles["period-tab--active"] : ""
              }`}
              onClick={() => {
                if (r !== range) track(AnalyticsEvent.StatsRangeSelect, { range_days: r });
                setRange(r);
              }}
            >
              {t(r === 7 ? "period7" : "period30")}
            </button>
          ))}
        </div>
      </div>

      <div className={styles["content-container"]}>
        <div className={styles["content"]}>
          {loading && !stats && <div className={styles["loading"]}>{t("loading")}</div>}

          {stats && !hasData && (
            <div className={styles["empty-state"]}>
              <Image src="/nothing-found.svg" alt="" width={40} height={40} />
              <span>{t("emptyTitle")}</span>
              <span className={styles["empty-hint"]}>{t("emptyHint")}</span>
            </div>
          )}

          {stats && hasData && (
            <>
              <StatsSummary items={summaryItems} />

              <CaloriesChart
                title={t("caloriesTitle")}
                unit={t("kcalUnit")}
                locale={locale}
                data={stats.days}
                referenceKcal={referenceKcal}
                referenceLabel={t("reference")}
                tickInterval={tickInterval}
              />

              {mealSlices.length > 0 && (
                <MealsBreakdown
                  title={t("mealsTitle")}
                  unit={t("kcalUnit")}
                  locale={locale}
                  totalKcal={Math.round(mealTotal)}
                  slices={mealSlices}
                />
              )}

              {micro && micro.loggedDays > 0 && (
                <>
                  {renderNutrients("vitamins", tFood("vitaminsSection"))}
                  {renderNutrients("minerals", tFood("mineralsSection"))}
                </>
              )}

              <WaterChart
                title={t("waterTitle")}
                unit={t("mlUnit")}
                locale={locale}
                data={stats.days}
                goalMl={waterGoalMl}
                goalLabel={t("goal")}
                tickInterval={tickInterval}
              />

              {topItems.length > 0 && (
                <TopProducts title={t("topTitle")} items={topItems} />
              )}
            </>
          )}

          <WeightCard days={range} onChange={() => void getUserProfile().then(setProfile)} />

          <section className={moduleStyles["card"]}>
            <h2 className={moduleStyles["card-title"]}>{t("reportTitle")}</h2>
            <p className={moduleStyles["weight-now"]}>{t("reportHint")}</p>
            <button
              type="button"
              className={moduleStyles["report-btn"]}
              disabled={report === "making"}
              onClick={() => void makeReport()}
            >
              {report === "making" ? t("reportMaking") : t("reportButton")}
            </button>
            {(report === "empty" || report === "error") && (
              <p className={moduleStyles["weight-error"]} role="alert">
                {t(report === "empty" ? "reportEmpty" : "reportError")}
              </p>
            )}
          </section>
        </div>
      </div>

    </div>
  );
};

export default StatisticsClient;
