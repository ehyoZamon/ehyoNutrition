"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { DayStat } from "@/lib/statistics";
import styles from "./statsModules.module.css";

type Props = {
  title: string;
  seriesName: string;
  unit: string;
  locale: string;
  data: DayStat[];
  referenceKcal: number | null;
  referenceLabel: string;
  tickInterval: number;
};

const CaloriesChart = ({
  title,
  seriesName,
  unit,
  locale,
  data,
  referenceKcal,
  referenceLabel,
  tickInterval,
}: Props) => (
  <section className={styles["card"]}>
    <h2 className={styles["card-title"]}>{title}</h2>

    {/* Explicit height: ResponsiveContainer collapses to 0 inside some WebViews otherwise */}
    <ResponsiveContainer width="100%" height={200}>
      <BarChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--color-border-light)" />
        <XAxis
          dataKey="label"
          tickLine={false}
          axisLine={false}
          interval={tickInterval}
          tick={{ fontSize: 11, fill: "var(--color-text-muted)" }}
        />
        <YAxis
          tickLine={false}
          axisLine={false}
          width={40}
          tick={{ fontSize: 11, fill: "var(--color-text-muted)" }}
          tickFormatter={(v: number) => v.toLocaleString(locale)}
        />
        <Tooltip
          cursor={{ fill: "var(--color-black-a04)" }}
          labelFormatter={(_label, payload) =>
            payload && payload[0] ? String((payload[0].payload as DayStat).fullLabel) : ""
          }
          formatter={(value) => `${Number(value).toLocaleString(locale)} ${unit}`}
        />
        {referenceKcal != null && (
          <ReferenceLine
            y={referenceKcal}
            stroke="var(--color-coral)"
            strokeDasharray="4 4"
            label={{ value: referenceLabel, position: "insideTopRight", fontSize: 10, fill: "var(--color-coral)" }}
          />
        )}
        <Bar
          dataKey="kcal"
          name={seriesName}
          fill="var(--color-primary)"
          radius={[6, 6, 0, 0]}
          maxBarSize={28}
        />
      </BarChart>
    </ResponsiveContainer>
  </section>
);

export default CaloriesChart;
