// lib/weightLog.ts
// История веса: одна запись в день, хранится в app_db (уходит в резервную копию).
// Текущий вес в профиле — это последняя запись: по нему считаются нормы.

import { getDB, initDB, persistWeb } from "./db";
import { getUserProfile, isValidWeight, saveUserProfile } from "./userProfile";

export type WeightPoint = { date: string; kg: number };

async function ready() {
  const db = getDB() ?? (await initDB());
  if (!db) throw new Error("[weight] БД не инициализирована");
  return db;
}

/** Записи по возрастанию даты. */
export async function getWeights(from = "0000-00-00"): Promise<WeightPoint[]> {
  const res = await (await ready()).query(`SELECT date, kg FROM weight_log WHERE date >= ? ORDER BY date`, [from]);
  return (res.values ?? []) as WeightPoint[];
}

/**
 * Записывает вес за день. Самая свежая запись становится весом профиля;
 * запись задним числом профиль не трогает.
 */
export async function saveWeight(date: string, kg: number): Promise<void> {
  if (!isValidWeight(kg)) throw new Error("[weight] недопустимый вес");
  const db = await ready();
  await db.run(`INSERT OR REPLACE INTO weight_log (date, kg) VALUES (?, ?)`, [date, kg]);
  await persistWeb();
  await syncProfileWeight();
}

export async function deleteWeight(date: string): Promise<void> {
  const db = await ready();
  await db.run(`DELETE FROM weight_log WHERE date = ?`, [date]);
  await persistWeb();
  await syncProfileWeight();
}

async function syncProfileWeight(): Promise<void> {
  const [points, profile] = await Promise.all([getWeights(), getUserProfile()]);
  const last = points[points.length - 1];
  if (last && profile && profile.weightKg !== last.kg) await saveUserProfile({ ...profile, weightKg: last.kg });
}
