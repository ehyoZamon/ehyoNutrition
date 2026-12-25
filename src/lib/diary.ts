// lib/diary.ts
import { getDB, persistWeb } from "./db";
import { notifyDiaryChanged, requestMealReminderSync } from "./reminderEvents";

export type DiaryEntryRow = {
  id: number;
  product_id: number;
  amount: number;
  date: string;
  meal: string;
  status: string; // 'consumed' | 'planned'
  from_plan: number; // 0/1 — was this 'consumed' row confirmed from a plan?
};

async function ensureDiaryDate(date: string) {
  const db = getDB();
  if (!db) return;
  await db.run(`INSERT OR IGNORE INTO diary_dates (date) VALUES (?)`, [date]);
}

// Удаляет запись из diary_dates, если для этой даты больше не осталось
// ни одной записи в diary — держим вспомогательную таблицу в актуальном состоянии.
async function cleanupDiaryDateIfEmpty(date: string) {
  const db = getDB();
  if (!db) return;

  const res = await db.query(`SELECT COUNT(*) as cnt FROM diary WHERE date = ?`, [date]);
  const count = (res.values?.[0] as any)?.cnt ?? 0;

  if (count === 0) {
    await db.run(`DELETE FROM diary_dates WHERE date = ?`, [date]);
  }
}

export async function addDiaryEntry(
  productId: number,
  amount: number,
  date: string,
  meal: string = "uncategorized",
  status: "consumed" | "planned" = "consumed"
) {
  const db = getDB();
  if (!db) throw new Error("DB не инициализирована");

  await ensureDiaryDate(date);
  await db.run(
    `INSERT INTO diary (product_id, amount, date, meal, status) VALUES (?, ?, ?, ?, ?)`,
    [productId, amount, date, meal, status]
  );
  await persistWeb();
  // Новое блюдо в Daily Plan — нужно (пере)запланировать напоминание о приёме пищи
  if (status === "planned") requestMealReminderSync();
}

// Обновляет количество (amount) уже существующей записи по id — используется
// окном редактирования (QuantitySheet в режиме "edit"). Дата записи не
// меняется, поэтому diary_dates трогать не нужно.
export async function updateDiaryEntry(id: number, amount: number, date: string) {
  const db = getDB();
  if (!db) throw new Error("DB не инициализирована");

  await db.run(`UPDATE diary SET amount = ? WHERE id = ? AND date = ?`, [amount, id, date]);
  await persistWeb();
}

// Подтверждает запланированный приём пищи ("Have you consumed this planned
// meal?" → "Yes"): переводит запись из 'planned' в 'consumed' и помечает
// from_plan=1, чтобы список "Consumed" мог показать бейдж "from your daily
// plan" рядом с типом приёма пищи. Дата не меняется — запись остаётся там,
// где была запланирована.
export async function confirmPlannedEntry(id: number, date: string) {
  const db = getDB();
  if (!db) throw new Error("DB не инициализирована");

  await db.run(
    `UPDATE diary SET status = 'consumed', from_plan = 1 WHERE id = ? AND date = ?`,
    [id, date]
  );
  await persistWeb();
  // Блюдо съедено — убираем его из напоминания
  requestMealReminderSync();
}

export async function deleteDiaryEntry(id: number, date: string) {
  const db = getDB();
  if (!db) throw new Error("DB не инициализирована");

  await db.run(`DELETE FROM diary WHERE id = ?`, [id]);
  await cleanupDiaryDateIfEmpty(date);
  await persistWeb();
  // Могла быть удалена запись из Daily Plan
  requestMealReminderSync();
}

export async function getDiaryEntriesByDate(date: string): Promise<DiaryEntryRow[]> {
  const db = getDB();
  if (!db) return [];

  const res = await db.query(`SELECT * FROM diary WHERE date = ? ORDER BY id ASC`, [date]);
  return (res.values ?? []) as DiaryEntryRow[];
}

// Все записи за диапазон дат [from, to] одним запросом (по индексу idx_diary_date) —
// для статистики за 7/30 дней вместо отдельного запроса на каждый день.
export async function getDiaryEntriesInRange(from: string, to: string): Promise<DiaryEntryRow[]> {
  const db = getDB();
  if (!db) return [];

  const res = await db.query(
    `SELECT * FROM diary WHERE date BETWEEN ? AND ? ORDER BY date ASC, id ASC`,
    [from, to]
  );
  return (res.values ?? []) as DiaryEntryRow[];
}

/** Группирует записи по дате (yyyy-MM-dd), сохраняя порядок внутри дня. */
export function groupEntriesByDate(rows: DiaryEntryRow[]): Map<string, DiaryEntryRow[]> {
  const byDate = new Map<string, DiaryEntryRow[]>();
  for (const row of rows) {
    let list = byDate.get(row.date);
    if (!list) {
      list = [];
      byDate.set(row.date, list);
    }
    list.push(row);
  }
  return byDate;
}

// ---------------------------------------------------------------------------
// План на несколько дней вперёд
// ---------------------------------------------------------------------------
// Запланированное блюдо — та же строка diary со status = 'planned', просто на
// любую дату (сегодня или позже). Отдельной таблицы нет: подсчёт нормы,
// подтверждение «Вы поели?» и напоминания работают с планом одинаково для
// любого дня. Высокоуровневые операции (проверка, копирование дня, сводка
// истории для ИИ) — в lib/mealPlan.ts.

export type PlannedEntryInput = {
  productId: number;
  grams: number;
  date: string; // yyyy-MM-dd
  meal: string;
};

/**
 * Добавляет несколько запланированных записей одной транзакцией.
 * replaceDates — даты, план которых сначала очищается (только 'planned';
 * съеденное не трогаем). Возвращает число добавленных строк.
 */
export async function addPlannedEntries(
  items: PlannedEntryInput[],
  replaceDates: string[] = []
): Promise<number> {
  const db = getDB();
  if (!db) throw new Error("DB не инициализирована");
  if (items.length === 0 && replaceDates.length === 0) return 0;

  const dates = Array.from(new Set(items.map((i) => i.date)));
  await db.executeSet([
    ...replaceDates.map((date) => ({
      statement: `DELETE FROM diary WHERE date = ? AND status = 'planned'`,
      values: [date],
    })),
    ...dates.map((date) => ({
      statement: `INSERT OR IGNORE INTO diary_dates (date) VALUES (?)`,
      values: [date],
    })),
    ...items.map((i) => ({
      statement: `INSERT INTO diary (product_id, amount, date, meal, status) VALUES (?, ?, ?, ?, 'planned')`,
      values: [i.productId, i.grams, i.date, i.meal],
    })),
    { statement: `DELETE FROM diary_dates WHERE date NOT IN (SELECT DISTINCT date FROM diary)`, values: [] },
  ]);

  await persistWeb();
  requestMealReminderSync();
  notifyDiaryChanged();
  return items.length;
}

/**
 * Удаляет план (только 'planned') за указанные даты; meal — только один приём
 * пищи. Возвращает число удалённых строк.
 */
export async function deletePlannedEntries(dates: string[], meal?: string): Promise<number> {
  const db = getDB();
  if (!db) throw new Error("DB не инициализирована");
  if (dates.length === 0) return 0;

  const marks = dates.map(() => "?").join(",");
  const mealSql = meal ? ` AND meal = ?` : "";
  const params = meal ? [...dates, meal] : [...dates];

  const res = await db.query(
    `SELECT COUNT(*) as cnt FROM diary WHERE status = 'planned' AND date IN (${marks})${mealSql}`,
    params
  );
  const count = Number((res.values?.[0] as { cnt?: number } | undefined)?.cnt ?? 0);
  if (count === 0) return 0;

  await db.executeSet([
    {
      statement: `DELETE FROM diary WHERE status = 'planned' AND date IN (${marks})${mealSql}`,
      values: params,
    },
    { statement: `DELETE FROM diary_dates WHERE date NOT IN (SELECT DISTINCT date FROM diary)`, values: [] },
  ]);

  await persistWeb();
  requestMealReminderSync();
  notifyDiaryChanged();
  return count;
}

/** Запланированные записи за диапазон [from, to] (для просмотра плана и для ИИ). */
export async function getPlannedEntriesInRange(from: string, to: string): Promise<DiaryEntryRow[]> {
  const db = getDB();
  if (!db) return [];

  const res = await db.query(
    `SELECT * FROM diary WHERE status = 'planned' AND date BETWEEN ? AND ? ORDER BY date ASC, id ASC`,
    [from, to]
  );
  return (res.values ?? []) as DiaryEntryRow[];
}

/**
 * Отметки календаря за диапазон: в какие дни что-то съедено, а в какие есть
 * план. Одна дата может быть в обоих наборах.
 */
export async function getDayMarksInRange(
  from: string,
  to: string
): Promise<{ consumed: Set<string>; planned: Set<string> }> {
  const consumed = new Set<string>();
  const planned = new Set<string>();
  const db = getDB();
  if (!db) return { consumed, planned };

  const res = await db.query(
    `SELECT DISTINCT date, status FROM diary WHERE date BETWEEN ? AND ?`,
    [from, to]
  );
  for (const row of (res.values ?? []) as { date: string; status: string }[]) {
    (row.status === "planned" ? planned : consumed).add(row.date);
  }
  return { consumed, planned };
}


// ---------------------------------------------------------------------------
// Пакетные операции для ИИ-помощника (lib/assistant): записать съеденное,
// удалить записи и вернуть их по «Отменить».
// ---------------------------------------------------------------------------
export type DiaryRowInput = Omit<DiaryEntryRow, "id">;

/** Добавляет записи одной транзакцией и возвращает их id (в том же порядке). */
export async function insertDiaryRows(rows: DiaryRowInput[]): Promise<number[]> {
  const db = getDB();
  if (!db) throw new Error("DB не инициализирована");
  if (rows.length === 0) return [];

  const res = await db.query(`SELECT COALESCE(MAX(id), 0) AS last FROM diary`);
  const last = Number((res.values?.[0] as { last?: number } | undefined)?.last ?? 0);

  await db.executeSet([
    ...Array.from(new Set(rows.map((r) => r.date))).map((date) => ({
      statement: `INSERT OR IGNORE INTO diary_dates (date) VALUES (?)`,
      values: [date],
    })),
    ...rows.map((r) => ({
      statement: `INSERT INTO diary (product_id, amount, date, meal, status, from_plan) VALUES (?, ?, ?, ?, ?, ?)`,
      values: [r.product_id, r.amount, r.date, r.meal, r.status, r.from_plan],
    })),
  ]);

  const added = await db.query(`SELECT id FROM diary WHERE id > ? ORDER BY id`, [last]);
  await persistWeb();
  requestMealReminderSync();
  notifyDiaryChanged();
  return ((added.values ?? []) as { id: number }[]).slice(0, rows.length).map((r) => r.id);
}

/** Удаляет записи по id и возвращает удалённые строки — чтобы их можно было вернуть. */
export async function deleteDiaryRows(ids: number[]): Promise<DiaryEntryRow[]> {
  const db = getDB();
  if (!db) throw new Error("DB не инициализирована");
  if (ids.length === 0) return [];

  const marks = ids.map(() => "?").join(",");
  const res = await db.query(`SELECT * FROM diary WHERE id IN (${marks})`, ids);
  const rows = (res.values ?? []) as DiaryEntryRow[];
  if (rows.length === 0) return [];

  await db.executeSet([
    { statement: `DELETE FROM diary WHERE id IN (${marks})`, values: ids },
    { statement: `DELETE FROM diary_dates WHERE date NOT IN (SELECT DISTINCT date FROM diary)`, values: [] },
  ]);
  await persistWeb();
  requestMealReminderSync();
  notifyDiaryChanged();
  return rows;
}
