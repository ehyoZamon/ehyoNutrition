// components/food-diary/foodTipCard.tsx
"use client";

// Одна короткая подсказка о сочетании продуктов за сегодня. Крестик убирает
// такие подсказки до завтра.

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { FoodTip } from "@/lib/foodTips";
import styles from "@/app/food-diary/foodDiary.module.css";

const HIDDEN_KEY = "food_tip_hidden";

const hiddenToday = () => {
  try {
    return localStorage.getItem(HIDDEN_KEY) === new Date().toDateString();
  } catch {
    return false;
  }
};

/** version меняется при любом изменении дневника */
export default function FoodTipCard({ version }: { version: string }) {
  const t = useTranslations("FoodDiary");
  const locale = useLocale();
  const [tip, setTip] = useState<FoodTip | null>(null);

  useEffect(() => {
    if (hiddenToday()) return;
    let cancelled = false;
    import("@/lib/foodTips")
      .then(({ loadFoodTip }) => loadFoodTip(locale))
      .then((found) => !cancelled && setTip(found))
      .catch((e) => console.error("Подсказка о сочетаниях:", e));
    return () => {
      cancelled = true;
    };
  }, [version, locale]);

  if (!tip) return null;
  return (
    <div className={styles["food-tip"]} role="note">
      <p className={styles["food-tip-text"]}>
        <b>{t(`tip_${tip.kind}_title`)}</b> {t(`tip_${tip.kind}`, { food: tip.food, add: tip.add?.join(", ") ?? "" })}
      </p>
      <button
        type="button"
        className={styles["icon-btn"]}
        aria-label={t("tipHide")}
        onClick={() => {
          setTip(null);
          try {
            localStorage.setItem(HIDDEN_KEY, new Date().toDateString());
          } catch {
            // не запомнится — покажется снова при следующем открытии
          }
        }}
      >
        <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true">
          <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}
