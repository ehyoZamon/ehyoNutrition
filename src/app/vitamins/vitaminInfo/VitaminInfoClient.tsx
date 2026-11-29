"use client";

import Image from "next/image";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations, useLocale } from "next-intl";
import styles from "./vitaminInfo.module.css";
import type { VitaminDetail } from "@/types/details";
import { AnalyticsEvent, track } from "@/lib/analytics";
import { getVitaminDetail } from "@/lib/details";

type Tab = "deficiency" | "overdose";

const Html = ({ html, className }: { html: string; className?: string }) => (
  <div className={className} dangerouslySetInnerHTML={{ __html: html }} />
);

// "Vitamin C" / "Витамин B12" -> "C" / "B12"; "Calcium" -> "Ca"
const getBadgeText = (title: string) => {
  const stripped = title.replace(/^(vitamin|витамин)\s+/i, "").trim();
  if (!stripped) return "?";
  if (stripped.length <= 4) return stripped;
  return stripped.charAt(0).toUpperCase() + stripped.charAt(1).toLowerCase();
};

const VitaminInfoClient = () => {
  const t = useTranslations("VitaminInfo");
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();

  // slug приходит из ?slug=..., useSearchParams уже возвращает декодированное значение
  const slug = searchParams.get("slug") ?? "";

  const [activeTab, setActiveTab] = useState<Tab>("deficiency");

  // при переходе на другой витамин возвращаемся на первую вкладку
  useEffect(() => {
    setActiveTab("deficiency");
  }, [slug]);

  // Статья из базы: key — для какого slug/языка она загружена (null — ещё грузится)
  const [loaded, setLoaded] = useState<{ key: string; vitamin: VitaminDetail | null } | null>(null);
  const key = `${locale}/${slug}`;

  useEffect(() => {
    let cancelled = false;
    getVitaminDetail(slug, locale)
      .catch((e) => {
        console.error(`Не удалось загрузить статью "${slug}":`, e);
        return null;
      })
      .then((vitamin) => {
        if (!cancelled) setLoaded({ key, vitamin });
      });
    return () => {
      cancelled = true;
    };
  }, [slug, locale, key]);

  const ready = loaded?.key === key;
  const vitamin = ready ? loaded.vitamin : null;

  // Аналитика: просмотр страницы витамина/минерала (или "не найдено" — нет данных по этому slug)
  const found = vitamin !== null;
  // (один раз на slug — повторная загрузка после смены языка событие не дублирует)
  const trackedSlug = useRef<string | null>(null);
  useEffect(() => {
    if (!slug || !ready || trackedSlug.current === slug) return;
    trackedSlug.current = slug;
    track(found ? AnalyticsEvent.VitaminInfoOpen : AnalyticsEvent.VitaminInfoNotFound, { slug });
  }, [slug, found, ready]);

  const handleTabSelect = (tab: Tab) => {
    if (tab !== activeTab) {
      track(AnalyticsEvent.VitaminInfoTabSelect, { slug, tab });
    }
    setActiveTab(tab);
  };

  const badgeText = useMemo(() => getBadgeText(vitamin?.title ?? ""), [vitamin?.title]);

  const isRu = locale === "ru";
  const descriptionParts = vitamin?.description.split("\n").filter(Boolean) ?? [];

  const tabs: { id: Tab; label: string; html: string }[] = vitamin
    ? [
        { id: "deficiency", label: t("deficiencySymptoms"), html: vitamin.deficiencyHtml },
        { id: "overdose", label: t("overdose"), html: vitamin.overdoseHtml },
      ]
    : [];
  const currentTab = tabs.find((tab) => tab.id === activeTab);

  return (
    <div className={styles["main-layout"]}>
      {/* Header — same structure as foodDiary (header-row + page-title) */}
      <div className={styles["header"]}>
        <div className={styles["header-row"]}>
          <button
            type="button"
            onClick={() => router.push("/food-diary")}
            className={styles["backlink"]}
            aria-label="back"
          >
            <Image src="/back.svg" alt="" width={20} height={20} />
          </button>
          <h1 className={styles["page-title"]}>{vitamin?.title ?? ""}</h1>
        </div>
      </div>

      <div className={styles["content-container"]}>
        <div className={styles["content"]}>
          {ready && !vitamin && (
            <p className={styles["status"]}>
              {isRu ? "Информация не найдена" : "Information not found"}
            </p>
          )}

          {vitamin && currentTab && (
            <>
              {/* Hero card instead of the banner photo */}

              <div className={styles["vitamin-description"]}>
                {descriptionParts.map((part, i) => (
                  <span key={i}>
                    {i > 0 && <br />}
                    {part}
                  </span>
                ))}
              </div>

              <div className={`${styles["vitamin-section"]} ${styles["key-functions"]}`}>
                <h3>{t("keyFunctions")}</h3>
                <Html html={vitamin.keyFunctionsHtml} />
              </div>

              {(vitamin.foodSourcesIntro || vitamin.foodSourcesNotesHtml) && (
                <div className={`${styles["vitamin-section"]} ${styles["top-food-sources"]}`}>
                  <h3>{t("topFoodSources")}</h3>
                  {vitamin.foodSourcesIntro && <p>{vitamin.foodSourcesIntro}</p>}
                  {vitamin.foodSourcesNotesHtml && <Html html={vitamin.foodSourcesNotesHtml} />}
                </div>
              )}

              <div className={`${styles["vitamin-section"]} ${styles["tabs-and-symptoms-section"]}`}>
                <div className={styles["tabs-and-symptoms"]}>
                  {tabs.map((tab) => (
                    <button
                      type="button"
                      key={tab.id}
                      onClick={() => handleTabSelect(tab.id)}
                      className={`${styles["tab"]} ${activeTab === tab.id ? styles["active"] : ""}`}
                      aria-pressed={activeTab === tab.id}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <Html className={styles["tabs-and-symptoms-content"]} html={currentTab.html} />
              </div>
            </>
          )}
        </div>
      </div>

    </div>
  );
};

export default VitaminInfoClient;