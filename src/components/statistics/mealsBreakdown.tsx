"use client";

import styles from "./statsModules.module.css";

export type MealSlice = {
  key: string;
  label: string;
  kcal: number;
  percent: number;
  color: string;
};

type Props = {
  title: string;
  unit: string;
  locale: string;
  totalKcal: number;
  slices: MealSlice[];
};

const RADIUS = 69;
const GAP = 2; // просвет между секторами, градусы

function donutArcs(slices: MealSlice[]) {
  const total = slices.reduce((sum, s) => sum + s.kcal, 0) || 1;
  const gap = slices.length > 1 ? GAP : 0;
  let start = 0;
  return slices.map((s) => {
    const full = (s.kcal / total) * 360;
    const arc = { key: s.key, color: s.color, start, length: Math.max(0.5, full - gap) };
    start += full;
    return arc;
  });
}

const MealsBreakdown = ({ title, unit, locale, totalKcal, slices }: Props) => (
  <section className={styles["card"]}>
    <h2 className={styles["card-title"]}>{title}</h2>

    <div className={styles["donut-wrap"]}>
      <svg className={styles["donut"]} viewBox="0 0 180 180" aria-hidden="true">
        {donutArcs(slices).map((arc) => (
          <circle
            key={arc.key}
            cx="90"
            cy="90"
            r={RADIUS}
            fill="none"
            stroke={arc.color}
            strokeWidth="26"
            pathLength="360"
            strokeDasharray={`${arc.length} 360`}
            strokeDashoffset={-arc.start}
          />
        ))}
      </svg>

      <div className={styles["donut-center"]}>
        <span className={styles["donut-total"]}>{totalKcal.toLocaleString(locale)}</span>
        <span className={styles["donut-unit"]}>{unit}</span>
      </div>
    </div>

    <div className={styles["legend"]}>
      {slices.map((slice) => (
        <div key={slice.key} className={styles["legend-row"]}>
          <span className={styles["legend-dot"]} style={{ background: slice.color }} />
          <span className={styles["legend-name"]}>{slice.label}</span>
          <span className={styles["legend-value"]}>
            {slice.kcal.toLocaleString(locale)} {unit}
          </span>
          <span className={styles["legend-percent"]}>{slice.percent}%</span>
        </div>
      ))}
    </div>
  </section>
);

export default MealsBreakdown;
