// Ориентир калорий для графика живёт рядом с профилем
export { estimateDailyKcal } from "@/lib/userProfile";

// ---- Types shared by the statistics page and its chart modules ----

export type MealKey = "breakfast" | "lunch" | "dinner" | "snacks" | "uncategorized";

export const MEAL_KEYS: MealKey[] = ["breakfast", "lunch", "dinner", "snacks", "uncategorized"];

export type DayStat = {
  date: string; // yyyy-MM-dd
  label: string; // short axis label ("пн" / "12")
  fullLabel: string; // tooltip title ("12 сентября")
  kcal: number; // only "consumed" entries
  waterMl: number;
  logged: boolean; // at least one consumed entry that day
};

export type Summary = {
  avgKcal: number;
  loggedDays: number;
  avgWaterMl: number;
  waterGoalDays: number;
};

// ---- Aggregation ----

export function summarize(days: DayStat[], waterGoalMl: number | null): Summary {
  const withKcal = days.filter((d) => d.kcal > 0);
  const withWater = days.filter((d) => d.waterMl > 0);

  return {
    avgKcal: withKcal.length
      ? Math.round(withKcal.reduce((sum, d) => sum + d.kcal, 0) / withKcal.length)
      : 0,
    loggedDays: days.filter((d) => d.logged).length,
    avgWaterMl: withWater.length
      ? Math.round(withWater.reduce((sum, d) => sum + d.waterMl, 0) / withWater.length)
      : 0,
    waterGoalDays: waterGoalMl ? days.filter((d) => d.waterMl >= waterGoalMl).length : 0,
  };
}
