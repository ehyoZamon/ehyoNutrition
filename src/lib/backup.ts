import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { getUserProfile, saveUserProfile, UserProfile } from "@/lib/userProfile";

import { loadMemory, saveMemory, type MemoryItem } from "@/lib/assistant/memory";
import { INSTALLED_PACKS_COLUMNS, initDB, getSqlite, closeDB } from "@/lib/db";
import { notifyCustomFoodsChanged } from "@/lib/customFoods";

const BACKUP_APP = "NutritionLib";
const BACKUP_FORMAT = 1;

type BackupFile = {
  app: string;
  format: number;
  exportedAt: string;
  profile: UserProfile | null;
  /** Что помнит ИИ-помощник; в старых файлах поля нет */
  assistantMemory?: MemoryItem[];
  db: unknown; // JsonSQLite из @capacitor-community/sqlite
};

export class BackupError extends Error {
  constructor(public code: "invalid-file" | "wrong-app" | "too-new" | "invalid-db") {
    super(code);
  }
}

/**
 * Собирает все данные в один JSON-объект.
 * db.exportToJson("full") выгружает ВСЕ таблицы базы, включая custom_foods и
 * custom_food_ingredients (блюда пользователя) — отдельно их собирать не нужно.
 */
async function buildBackup(): Promise<BackupFile> {
  const db = await initDB();
  if (!db) throw new Error("База данных недоступна");
  const { export: dbJson } = await db.exportToJson("full");
  const profile = await getUserProfile();

  return {
    app: BACKUP_APP,
    format: BACKUP_FORMAT,
    exportedAt: new Date().toISOString(),
    profile: profile ?? null,
    assistantMemory: await loadMemory(),
    db: dbJson,
  };
}

/** Экспорт: на устройстве — системное меню «Поделиться», в браузере — скачивание файла. */
export async function exportBackup(): Promise<void> {
  const backup = await buildBackup();
  const json = JSON.stringify(backup);
  const stamp = new Date().toISOString().slice(0, 10);
  const fileName = `nutritionlib-backup-${stamp}.json`;

  await shareFile(fileName, json, "application/json");
}

/** Текст (string) или двоичный файл: в приложении — «Поделиться», в браузере — скачивание. */
export async function shareFile(fileName: string, content: string | Uint8Array<ArrayBuffer>, type: string): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    const text = typeof content === "string";
    const { uri } = await Filesystem.writeFile({
      path: fileName,
      data: text ? content : toBase64(content),
      directory: Directory.Cache,
      ...(text ? { encoding: Encoding.UTF8 } : {}),
    });
    await Share.share({ title: fileName, url: uri });
    return;
  }

  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function toBase64(bytes: Uint8Array): string {
  let out = "";
  // частями: слишком длинный список аргументов роняет fromCharCode
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

/** Импорт: полностью заменяет текущие данные данными из файла. */
export async function importBackup(file: File): Promise<void> {
  let parsed: BackupFile;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw new BackupError("invalid-file");
  }

  if (!parsed || parsed.app !== BACKUP_APP || !parsed.db) {
    throw new BackupError("wrong-app");
  }
  if (typeof parsed.format !== "number" || parsed.format > BACKUP_FORMAT) {
    throw new BackupError("too-new");
  }

  const sqlite = getSqlite();
  const dbJson = { ...(parsed.db as { tables?: { name: string }[] }), overwrite: true };
  // В копиях до 25.12.2026 схема installed_packs испорчена комментариями — ставим верную
  dbJson.tables = dbJson.tables?.map((t) =>
    t.name === "installed_packs" ? { ...t, schema: INSTALLED_PACKS_COLUMNS } : t
  );
  const dbJsonString = JSON.stringify(dbJson);

  const { result } = await sqlite.isJsonValid(dbJsonString);
  if (!result) throw new BackupError("invalid-db");

  // Закрываем текущее соединение, затем импортируем.
  await closeDB();
  await sqlite.importFromJson(dbJsonString);

  // Открываем восстановленную базу: недостающие таблицы и колонки добавятся сами,
  // а в браузере она заодно сохранится в IndexedDB
  await initDB();

  if (parsed.profile) {
    await saveUserProfile(parsed.profile);
  }
  if (Array.isArray(parsed.assistantMemory)) await saveMemory(parsed.assistantMemory);

  // Блюда пользователя пришли из бэкапа — списки (AddFoodSheet, Products) перечитывают их.
  notifyCustomFoodsChanged();
}