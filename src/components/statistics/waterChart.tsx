"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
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
  goalMl: number | null;
  goalLabel: string;
  tickInterval: number;
};

const REACHED = "var(--color-blue)";
const NOT_REACHED = "var(--color-blue-pale)";

const WaterChart = ({
  title,
  seriesName,
  unit,
  locale,
  data,
  goalMl,
  goalLabel,
  tickInterval,
}: Props) => (
  <section className={styles["card"]}>
    <h2 className={styles["card-title"]}>{title}</h2>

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
        {goalMl != null && (
          <ReferenceLine
            y={goalMl}
            stroke="var(--color-blue)"
            strokeDasharray="4 4"
            label={{ value: goalLabel, position: "insideTopRight", fontSize: 10, fill: "var(--color-blue)" }}
          />
        )}
        <Bar dataKey="waterMl" name={seriesName} radius={[6, 6, 0, 0]} maxBarSize={28}>
          {data.map((day) => (
            <Cell
              key={day.date}
              fill={goalMl != null && day.waterMl >= goalMl ? REACHED : NOT_REACHED}
            />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  </section>
);

export default WaterChart;
