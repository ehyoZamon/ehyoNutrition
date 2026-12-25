"use client";

import { useState } from "react";
import type { DayStat } from "@/lib/statistics";
import styles from "./statsModules.module.css";

/** Круглый шаг шкалы, чтобы весь диапазон уместился в 4 деления: 562 -> 600. */
function niceStep(max: number): number {
  const raw = Math.max(max, 4) / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => s * power >= raw) ?? 10;
  return step * power;
}

type DayBarsProps = {
  title: string;
  unit: string;
  locale: string;
  data: DayStat[];
  value: (day: DayStat) => number;
  color: (day: DayStat) => string;
  /** Пунктирная линия: ориентир калорий, норма воды */
  line: { value: number | null; label: string; color: string };
  /** 0 — подписан каждый день, 2 — каждый третий */
  tickInterval: number;
};

/**
 * Столбики по дням — на обычной вёрстке, без библиотеки графиков: она была самым
 * тяжёлым кодом приложения и заметно тормозила открытие статистики.
 * Нажатие на столбик показывает точное значение.
 */
export function DayBars({ title, unit, locale, data, value, color, line, tickInterval }: DayBarsProps) {
  const [picked, setPicked] = useState<string | null>(null);
  const step = niceStep(Math.max(line.value ?? 0, ...data.map(value)));
  const top = step * 4;
  const percent = (v: number) => `${Math.min(100, (v / top) * 100)}%`;
  const valueLabel = (day: DayStat) => `${value(day).toLocaleString(locale)} ${unit}`;

  return (
    <section className={styles["card"]}>
      <h2 className={styles["card-title"]}>{title}</h2>
      <div className={styles["bars"]}>
        {[4, 3, 2, 1, 0].map((n) => (
          <div key={n} className={styles["bars-grid"]} style={{ bottom: `${n * 25}%` }} aria-hidden="true">
            <span>{(n * step).toLocaleString(locale)}</span>
          </div>
        ))}
        <div className={styles["bars-days"]}>
          {data.map((day, i) => (
            <button
              key={day.date}
              type="button"
              className={styles["bars-day"]}
              aria-label={`${day.fullLabel}: ${valueLabel(day)}`}
              onClick={() => setPicked((prev) => (prev === day.date ? null : day.date))}
              onBlur={() => setPicked(null)}
            >
              <span className={styles["bars-bar"]} style={{ height: percent(value(day)), background: color(day) }} />
              {i % (tickInterval + 1) === 0 && <span className={styles["bars-label"]}>{day.label}</span>}
              {picked === day.date && (
                <span
                  className={styles["bars-tip"]}
                  data-side={i < data.length / 3 ? "left" : i >= (data.length * 2) / 3 ? "right" : undefined}
                >
                  {day.fullLabel}
                  <b>{valueLabel(day)}</b>
                </span>
              )}
            </button>
          ))}
        </div>
        {line.value != null && (
          <div className={styles["bars-line"]} style={{ bottom: percent(line.value), color: line.color }}>
            <span>{line.label}</span>
          </div>
        )}
      </div>
    </section>
  );
}

type Props = {
  title: string;
  unit: string;
  locale: string;
  data: DayStat[];
  referenceKcal: number | null;
  referenceLabel: string;
  tickInterval: number;
};

const CaloriesChart = ({ title, unit, locale, data, referenceKcal, referenceLabel, tickInterval }: Props) => (
  <DayBars
    title={title}
    unit={unit}
    locale={locale}
    data={data}
    value={(day) => day.kcal}
    color={() => "var(--color-primary)"}
    line={{ value: referenceKcal, label: referenceLabel, color: "var(--color-coral-text)" }}
    tickInterval={tickInterval}
  />
);

export default CaloriesChart;
