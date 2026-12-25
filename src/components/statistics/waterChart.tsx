"use client";

import type { DayStat } from "@/lib/statistics";
import { DayBars } from "./caloriesChart";

type Props = {
  title: string;
  unit: string;
  locale: string;
  data: DayStat[];
  goalMl: number | null;
  goalLabel: string;
  tickInterval: number;
};

const REACHED = "var(--color-blue)";
const NOT_REACHED = "var(--color-blue-pale)";

const WaterChart = ({ title, unit, locale, data, goalMl, goalLabel, tickInterval }: Props) => (
  <DayBars
    title={title}
    unit={unit}
    locale={locale}
    data={data}
    value={(day) => day.waterMl}
    color={(day) => (goalMl != null && day.waterMl >= goalMl ? REACHED : NOT_REACHED)}
    line={{ value: goalMl, label: goalLabel, color: "var(--color-water)" }}
    tickInterval={tickInterval}
  />
);

export default WaterChart;
