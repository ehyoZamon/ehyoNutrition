"use client";

import { useEffect, useMemo, useState } from "react";
import { addDays, format } from "date-fns";
import { ru, enUS } from "date-fns/locale";
import { useLocale, useTranslations } from "next-intl";
import { isValidWeight, sanitizeWeightInput } from "@/lib/userProfile";
import { deleteWeight, getWeights, saveWeight, type WeightPoint } from "@/lib/weightLog";
import styles from "./statsModules.module.css";

const W = 320;
const H = 110;
const PAD = 8;

/** История веса: график за выбранный период и запись на сегодня. Без оценок и целей. */
export default function WeightCard({ days, onChange }: { days: number; onChange: () => void }) {
  const t = useTranslations("Statistics");
  const locale = useLocale();
  const dateLocale = locale === "ru" ? ru : enUS;
  const [points, setPoints] = useState<WeightPoint[] | null>(null);
  const [input, setInput] = useState("");
  const [error, setError] = useState(false);
  const today = format(new Date(), "yyyy-MM-dd");
  // За неделю вес почти не меняется, поэтому показываем не меньше трёх месяцев
  const from = format(addDays(new Date(), -Math.max(days, 90)), "yyyy-MM-dd");

  useEffect(() => {
    let cancelled = false;
    getWeights(from)
      .then((list) => !cancelled && setPoints(list))
      .catch((e) => console.error("Не удалось прочитать вес:", e));
    return () => {
      cancelled = true;
    };
  }, [from]);

  const line = useMemo(() => {
    if (!points || points.length < 2) return null;
    const x = points.map((p) => Date.parse(p.date));
    const y = points.map((p) => p.kg);
    const [x0, x1] = [x[0], x[x.length - 1]];
    // Шкала не уже 4 кг: иначе обычные колебания в 300 г выглядят как обрыв
    const mid = (Math.min(...y) + Math.max(...y)) / 2;
    const half = Math.max(2, (Math.max(...y) - Math.min(...y)) / 2);
    return points.map((_, i) => ({
      x: PAD + ((x[i] - x0) / (x1 - x0)) * (W - 2 * PAD),
      y: PAD + ((mid + half - y[i]) / (2 * half)) * (H - 2 * PAD),
    }));
  }, [points]);

  const reload = async () => {
    setPoints(await getWeights(from));
    onChange();
  };
  const save = async () => {
    const kg = Number(input);
    if (!isValidWeight(kg)) return setError(true);
    try {
      await saveWeight(today, kg);
      setInput("");
      await reload();
    } catch (e) {
      console.error("Не удалось сохранить вес:", e);
      setError(true);
    }
  };

  if (!points) return null;
  const last = points[points.length - 1];
  const kg = (v: number) => `${v.toLocaleString(locale, { maximumFractionDigits: 1 })} ${t("kgUnit")}`;
  const day = (date: string) => format(new Date(`${date}T00:00:00`), "d MMM", { locale: dateLocale });

  return (
    <section className={styles["card"]}>
      <h2 className={styles["card-title"]}>{t("weightTitle")}</h2>
      {last ? (
        <p className={styles["weight-now"]}>
          <b>{kg(last.kg)}</b> {day(last.date)}
          {last.date === today && (
            <button type="button" className={styles["weight-delete"]} onClick={() => void deleteWeight(today).then(reload)}>
              {t("weightDelete")}
            </button>
          )}
        </p>
      ) : (
        <p className={styles["weight-now"]}>{t("weightHint")}</p>
      )}
      {line && (
        <>
          <svg className={styles["weight-chart"]} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("weightTitle")}>
            <polyline
              points={line.map((p) => `${p.x},${p.y}`).join(" ")}
              fill="none"
              stroke="var(--color-primary)"
              strokeWidth="2.5"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            {line.map((p, i) => (
              <circle key={points[i].date} cx={p.x} cy={p.y} r="3.5" fill="var(--color-green-dark)" />
            ))}
          </svg>
          <p className={styles["weight-ends"]}>
            <span>{`${day(points[0].date)}, ${kg(points[0].kg)}`}</span>
            <span>{`${day(last.date)}, ${kg(last.kg)}`}</span>
          </p>
        </>
      )}
      <form
        className={styles["weight-form"]}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          type="text"
          inputMode="decimal"
          value={input}
          placeholder={t("weightPlaceholder")}
          aria-label={t("weightPlaceholder")}
          aria-invalid={error || undefined}
          onChange={(e) => {
            setInput(sanitizeWeightInput(e.target.value));
            setError(false);
          }}
        />
        <button type="submit" disabled={!input}>
          {t("weightSave")}
        </button>
      </form>
      {error && (
        <p className={styles["weight-error"]} role="alert">
          {t("weightInvalid")}
        </p>
      )}
    </section>
  );
}
