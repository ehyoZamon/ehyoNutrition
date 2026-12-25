"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { format, subDays } from "date-fns";
import { useLocale, useTranslations } from "next-intl";
import { getDiaryEntriesByDate } from "@/lib/diary";
import { getUserProfile, UserProfile } from "@/lib/userProfile";
import { analyzeDiaryNutrition } from "@/lib/nutritionEngineAdapter";
import { FOOD_GROUP_ORDER, summarizeFoodGroups } from "@/lib/foodGroups";
import productsEn from "@/data/en/products.json";
import productsRu from "@/data/ru/products.json";
import styles from "./insights.module.css";

type Product = { id: number; name: string; category: string; link: string };
type Insight = { nutrient: string; daysBelowTarget: number; averageCoverage: number };

export default function InsightsClient() {
  const locale = useLocale();
  const t = useTranslations("Insights");
  const products = useMemo(() => (locale === "ru" ? productsRu : productsEn) as Product[], [locale]);
  const productMap = useMemo(() => new Map(products.map((product) => [product.id, product])), [products]);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [insights, setInsights] = useState<Insight[]>([]);
  const [groups, setGroups] = useState<Array<{ group: string; grams: number }>>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => { getUserProfile().then(setProfile); }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      const dates = Array.from({ length: 7 }, (_, index) => format(subDays(new Date(), 6 - index), "yyyy-MM-dd"));
      const days = await Promise.all(dates.map((date) => getDiaryEntriesByDate(date)));
      const allEntries = days.flat();
      const analyses = await Promise.all(days.map((entries) => analyzeDiaryNutrition(
        entries.map((entry) => ({ id: entry.id, productId: entry.product_id, grams: entry.amount })), productMap, profile
      )));
      const aggregate = new Map<string, { name: string; total: number; loggedDays: number; below: number }>();
      analyses.forEach((analysis, day) => analysis.coverage.forEach((coverage) => {
        const current = aggregate.get(coverage.nutrient.slug) ?? { name: coverage.nutrient.name, total: 0, loggedDays: 0, below: 0 };
        current.total += Math.min(coverage.percent, 100);
        if (days[day].length > 0) { current.loggedDays += 1; if (coverage.percent < 100) current.below += 1; }
        aggregate.set(coverage.nutrient.slug, current);
      }));
      if (cancelled) return;
      setInsights(Array.from(aggregate.values())
        .filter((item) => item.loggedDays > 0 && item.below > 0)
        .map((item) => ({ nutrient: item.name, daysBelowTarget: item.below, averageCoverage: item.total / item.loggedDays }))
        .sort((a, b) => b.daysBelowTarget - a.daysBelowTarget || a.averageCoverage - b.averageCoverage)
        .slice(0, 5));
      setGroups(summarizeFoodGroups(allEntries.map((entry) => ({ productId: entry.product_id, grams: entry.amount })), productMap));
      setLoading(false);
    };
    load().catch((error) => { console.error("Не удалось загрузить инсайты", error); if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [productMap, profile]);

  return <main className={styles.page}>
    <header><h1>{t("title")}</h1><p>{t("subtitle")}</p></header>
    {loading ? <p>{t("loading")}</p> : <>
      <section><h2>{t("recurringGaps")}</h2>{insights.length ? <ul className={styles.list}>{insights.map((item) => <li key={item.nutrient}><strong>{item.nutrient}</strong><span>{t("belowTarget", { days: item.daysBelowTarget, percent: Math.round(item.averageCoverage) })}</span></li>)}</ul> : <p>{t("noData")}</p>}</section>
      <section><h2>{t("foodGroups")}</h2><p className={styles.note}>{t("foodGroupsNote")}</p><div className={styles.groups}>{groups.filter((item) => FOOD_GROUP_ORDER.includes(item.group as typeof FOOD_GROUP_ORDER[number])).map((item) => <div key={item.group}><span>{t(`groups.${item.group}`)}</span><b>{item.grams} {t("grams")}</b></div>)}</div></section>
    </>}
    <Link className={styles.back} href="/food-diary">{t("backToDiary")}</Link>
  </main>;
}
