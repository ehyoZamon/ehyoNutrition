// components/food-diary/shoppingList.tsx
"use client";

// Список покупок по плану питания. Состав считает lib/shoppingList.ts; здесь —
// окно с галочками (хранятся на телефоне) и кнопкой «Поделиться».

import { useEffect, useState } from "react";
import { addDays, format } from "date-fns";
import { useLocale, useTranslations } from "next-intl";
import { Capacitor } from "@capacitor/core";
import { Share } from "@capacitor/share";
import BodyPortal from "@/components/BodyPortal";
import { useBackHandler } from "@/lib/backHandler";
import { PLAN_HORIZON_DAYS } from "@/lib/mealPlan";
import { buildShoppingList, type ShopItem } from "@/lib/shoppingList";
import styles from "@/app/food-diary/foodDiary.module.css";

const PERIODS = [
  { days: 3, label: "preset3Days" },
  { days: 7, label: "presetWeek" },
  { days: PLAN_HORIZON_DAYS, label: "shopAll" },
] as const;

const STORAGE_KEY = "shopping_bought";
const KEEP_MS = 7 * 86_400_000; // через неделю список новый — старые галочки не нужны

const readBought = (): Set<string> => {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as { at: number; keys: string[] } | null;
    return new Set(saved && Date.now() - saved.at < KEEP_MS ? saved.keys : []);
  } catch {
    return new Set();
  }
};

const saveBought = (keys: Set<string>) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ at: Date.now(), keys: Array.from(keys) }));
  } catch {
    // не сохранится — список всё равно работает до закрытия приложения
  }
};

export default function ShoppingList({ onClose }: { onClose: () => void }) {
  const t = useTranslations("FoodDiary");
  const locale = useLocale();
  const [days, setDays] = useState<number>(7);
  const [items, setItems] = useState<ShopItem[] | null>(null);
  const [bought, setBought] = useState(readBought);
  const [copied, setCopied] = useState(false);
  useBackHandler(() => {
    onClose();
    return true;
  }, true);

  useEffect(() => {
    let cancelled = false;
    const now = new Date();
    buildShoppingList(format(now, "yyyy-MM-dd"), format(addDays(now, days - 1), "yyyy-MM-dd"), locale)
      .then((list) => !cancelled && setItems(list))
      .catch((e) => {
        console.error("Не удалось составить список покупок:", e);
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [days, locale]);

  const toggle = (key: string) => {
    const next = new Set(bought);
    if (!next.delete(key)) next.add(key);
    setBought(next);
    saveBought(next);
  };

  const share = async () => {
    const left = (items ?? []).filter((i) => !bought.has(i.key));
    const text = `${t("shopTitle")}:\n${left.map((i) => `• ${i.name} — ${i.amount}`).join("\n")}`;
    try {
      if (Capacitor.isNativePlatform() || typeof navigator.share === "function") {
        await Share.share({ text });
      } else {
        await navigator.clipboard.writeText(text);
        setCopied(true);
      }
    } catch {
      // человек закрыл меню «Поделиться»
    }
  };

  return (
    <BodyPortal>
      <div className={`${styles["plan-confirm-overlay"]} ${styles["planner-overlay"]}`} onClick={onClose}>
        <div className={styles["planner"]} role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
          <div className={styles["planner-head"]}>
            <h2 className={styles["planner-title"]}>{t("shopTitle")}</h2>
            <button type="button" className={styles["link-btn"]} onClick={onClose}>
              {t("close")}
            </button>
          </div>
          <div className={styles["planner-body"]}>
            <div className={styles["segments"]}>
              {PERIODS.map((p) => (
                <button
                  key={p.days}
                  type="button"
                  aria-pressed={days === p.days}
                  className={`${styles["segment"]} ${days === p.days ? styles["segment--active"] : ""}`}
                  onClick={() => setDays(p.days)}
                >
                  {t(p.label)}
                </button>
              ))}
            </div>
            {items?.length === 0 && <p className={styles["mode-hint"]}>{t("shopEmpty")}</p>}
            {items && items.length > 0 && <p className={styles["mode-hint"]}>{t("shopHint")}</p>}
            {items?.map((item) => (
              <label key={item.key} className={styles["shop-item"]} data-bought={bought.has(item.key) || undefined}>
                <input type="checkbox" checked={bought.has(item.key)} onChange={() => toggle(item.key)} />
                <span className={styles["shop-name"]}>{item.name}</span>
                <span className={styles["shop-amount"]}>{item.amount}</span>
              </label>
            ))}
          </div>
          {items && items.length > 0 && (
            <div className={styles["planner-footer"]}>
              <button type="button" className={styles["add-button"]} onClick={share}>
                {copied ? t("shopCopied") : t("shopShare")}
              </button>
            </div>
          )}
        </div>
      </div>
    </BodyPortal>
  );
}
