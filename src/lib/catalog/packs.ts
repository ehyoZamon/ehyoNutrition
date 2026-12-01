// lib/catalog/packs.ts
//
// Пакеты продуктов: скачивание с CDN, установка в базу каталога, удаление.
//
// Как устроено:
//   • CDN: index.json (список пакетов) + <id>-v<version>.json.gz (сам пакет),
//     их собирает scripts/build-pack.mjs. Адрес индекса — NEXT_PUBLIC_PACKS_INDEX_URL.
//   • Установка: скачать -> распаковать gzip -> проверить sha256 и формат ->
//     сохранить JSON в папку приложения (packs/<id>.json) -> импортировать в базу
//     каталога одной транзакцией -> записать в реестр installed_packs (app_db).
//   • База каталога перекопируется из APK при обновлении приложения, и пакеты из
//     неё пропадают. ensurePacksApplied() при старте сравнивает реестр с отметкой
//     meta.packs в базе и накатывает пакеты заново из сохранённых файлов (а если
//     файла нет — например, после восстановления бэкапа на другом телефоне —
//     скачивает пакет повторно по сохранённому url).
//   • Удаление и обновление пакета: база возвращается к исходной (перекопирование
//     из assets), затем накатываются оставшиеся пакеты. Так из каталога гарантированно
//     уходит всё, что принёс удалённый пакет, и ничего лишнего.
//
// Все операции выполняются строго по очереди.

import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { getDB, initDB, persistWeb } from "@/lib/db";
import { catalogWriter, initCatalog, recopyCatalog } from "./catalogDb";
import { notifyCatalogChanged } from "./catalogEvents";
import { importPackIntoCatalog, readAppliedPacks, type ImportResult } from "./packImport";
import {
  PackError,
  parsePack,
  validateIndex,
  type LocalizedText,
  type PackIndexEntry,
  type ProductPack,
} from "./packFormat";

export { PackError, localized } from "./packFormat";
export type { PackIndexEntry, ProductPack, LocalizedText } from "./packFormat";

/** Адрес index.json на CDN. Пусто — раздел «Пакеты» работает только с файлами. */
export const PACKS_INDEX_URL = process.env.NEXT_PUBLIC_PACKS_INDEX_URL ?? "";

const PACKS_DIR = "packs";

export type InstalledPack = {
  id: string;
  version: number;
  title: LocalizedText;
  url: string | null;
  sha256: string | null;
  productCount: number;
  addedIds: number[];
  installedAt: string;
};

export type PackProgress =
  | { stage: "download"; loaded: number; total: number | null }
  | { stage: "verify" | "import" | "rebuild" };

// ---------------------------------------------------------------------------
// Очередь: установка/удаление/накатывание не должны пересекаться
// ---------------------------------------------------------------------------
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

// ---------------------------------------------------------------------------
// Реестр (app_db.installed_packs)
// ---------------------------------------------------------------------------
type RegistryRow = {
  id: string;
  version: number;
  title: string;
  url: string | null;
  sha256: string | null;
  product_count: number;
  added_ids: string;
  installed_at: string;
};

async function appDb() {
  const db = getDB() ?? (await initDB());
  if (!db) throw new PackError("storage", "База данных недоступна");
  return db;
}

const parseJsonSafe = <T>(text: string | null | undefined, fallback: T): T => {
  try {
    return text ? (JSON.parse(text) as T) : fallback;
  } catch {
    return fallback;
  }
};

export async function listInstalledPacks(): Promise<InstalledPack[]> {
  const db = await appDb();
  const res = await db.query(`SELECT * FROM installed_packs ORDER BY installed_at, id`);
  return ((res.values ?? []) as RegistryRow[])
    .filter((r) => typeof r.id === "string")
    .map((r) => ({
      id: r.id,
      version: r.version,
      title: parseJsonSafe<LocalizedText>(r.title, { en: r.id }),
      url: r.url,
      sha256: r.sha256,
      productCount: r.product_count,
      addedIds: parseJsonSafe<number[]>(r.added_ids, []),
      installedAt: r.installed_at,
    }));
}

async function saveRegistry(pack: ProductPack, meta: { url: string | null; sha256: string | null }, addedIds: number[]) {
  const db = await appDb();
  await db.run(
    `INSERT OR REPLACE INTO installed_packs (id, version, title, url, sha256, product_count, added_ids, installed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      pack.id,
      pack.version,
      JSON.stringify(pack.title),
      meta.url,
      meta.sha256,
      pack.products.length,
      JSON.stringify(addedIds),
      new Date().toISOString(),
    ]
  );
  await persistWeb();
}

async function deleteRegistry(id: string) {
  const db = await appDb();
  await db.run(`DELETE FROM installed_packs WHERE id = ?`, [id]);
  await persistWeb();
}

// ---------------------------------------------------------------------------
// Файлы пакетов в папке приложения
// ---------------------------------------------------------------------------
const packPath = (id: string) => `${PACKS_DIR}/${id}.json`;

async function writePackFile(id: string, json: string) {
  try {
    await Filesystem.writeFile({
      path: packPath(id),
      data: json,
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      recursive: true,
    });
  } catch (e) {
    throw new PackError("storage", `Не удалось сохранить пакет: ${(e as Error)?.message ?? e}`);
  }
}

async function readPackFile(id: string): Promise<string | null> {
  try {
    const { data } = await Filesystem.readFile({ path: packPath(id), directory: Directory.Data, encoding: Encoding.UTF8 });
    return typeof data === "string" ? data : await (data as Blob).text();
  } catch {
    return null; // файла нет
  }
}

async function deletePackFile(id: string) {
  await Filesystem.deleteFile({ path: packPath(id), directory: Directory.Data }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Скачивание, распаковка, проверка
// ---------------------------------------------------------------------------
const isGzip = (b: Uint8Array) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;

async function bytesToText(bytes: Uint8Array): Promise<string> {
  if (!isGzip(bytes)) return new TextDecoder().decode(bytes);
  if (typeof DecompressionStream === "undefined") {
    throw new PackError("invalid-format", "Устройство не умеет распаковывать gzip — обновите WebView");
  }
  try {
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"));
    return await new Response(stream).text();
  } catch {
    // обрыв загрузки / битый архив
    throw new PackError("checksum", "Пакет повреждён (не удалось распаковать) — скачайте его ещё раз");
  }
}

async function sha256Hex(text: string): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null; // нет WebCrypto (не https-контекст) — проверку пропускаем
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function download(url: string, expectedSize: number | null, onProgress?: (p: PackProgress) => void) {
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store" });
  } catch {
    throw new PackError("network", "Нет связи с сервером пакетов");
  }
  if (!res.ok) throw new PackError("network", `Сервер пакетов ответил ${res.status}`);

  const total = Number(res.headers.get("content-length")) || expectedSize || null;
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    onProgress?.({ stage: "download", loaded: buf.length, total });
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress?.({ stage: "download", loaded, total });
  }
  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

async function downloadPack(entry: { url: string; size?: number | null; sha256?: string | null }, onProgress?: (p: PackProgress) => void) {
  const bytes = await download(entry.url, entry.size ?? null, onProgress);
  onProgress?.({ stage: "verify" });
  const json = await bytesToText(bytes);
  const hash = await sha256Hex(json);
  if (entry.sha256 && hash && hash !== entry.sha256) {
    throw new PackError("checksum", "Пакет скачался с ошибкой (не совпала контрольная сумма) — попробуйте ещё раз");
  }
  return { json, pack: parsePack(json), sha256: hash ?? entry.sha256 ?? null };
}

/** Список пакетов на CDN. */
export async function fetchPackIndex(indexUrl = PACKS_INDEX_URL): Promise<PackIndexEntry[]> {
  if (!indexUrl) return [];
  let data: unknown;
  try {
    const res = await fetch(indexUrl, { cache: "no-store" });
    if (!res.ok) throw new Error(String(res.status));
    data = await res.json();
  } catch {
    throw new PackError("network", "Не удалось получить список пакетов");
  }
  validateIndex(data);
  // относительные url — от адреса индекса
  return data.packs.map((p) => ({ ...p, url: new URL(p.url, indexUrl).href }));
}

// ---------------------------------------------------------------------------
// Установка / удаление
// ---------------------------------------------------------------------------
export type InstallResult = ImportResult & { pack: ProductPack; rebuilt: boolean };

async function install(
  json: string,
  pack: ProductPack,
  meta: { url: string | null; sha256: string | null },
  onProgress?: (p: PackProgress) => void
): Promise<InstallResult> {
  const installed = await listInstalledPacks();
  const previous = installed.find((p) => p.id === pack.id);

  // Файл — до импорта: если приложение закроется посередине, при следующем
  // запуске ensurePacksApplied() доведёт дело до конца.
  await writePackFile(pack.id, json);

  // Новая версия уже установленного пакета: база — к исходной, затем все пакеты
  // заново (так из каталога уходит то, что новая версия убрала).
  if (previous && previous.version !== pack.version) {
    onProgress?.({ stage: "rebuild" });
    const others = installed.filter((p) => p.id !== pack.id);
    const results = await rebuildCatalog([...others, { ...previous, version: pack.version }], { [pack.id]: pack });
    const result = results.get(pack.id)!;
    // added_ids — то, чего нет в базовом каталоге и других пакетах (результат последнего накатывания)
    await saveRegistry(pack, meta, result.addedIds);
    return { ...result, pack, rebuilt: true };
  }

  onProgress?.({ stage: "import" });
  await initCatalog();
  const result = await importPackIntoCatalog(catalogWriter, pack);
  // При повторной установке той же версии добавленные ранее продукты уже в базе —
  // сохраняем исходный список, чтобы предупреждение при удалении оставалось точным.
  const addedIds = previous ? Array.from(new Set([...previous.addedIds, ...result.addedIds])) : result.addedIds;
  await saveRegistry(pack, meta, addedIds);
  notifyCatalogChanged();
  return { ...result, pack, rebuilt: false };
}

/** Скачивает пакет с CDN и устанавливает его. */
export function installPackFromCdn(entry: PackIndexEntry, onProgress?: (p: PackProgress) => void): Promise<InstallResult> {
  return serial(async () => {
    const { json, pack, sha256 } = await downloadPack(entry, onProgress);
    if (pack.id !== entry.id || pack.version !== entry.version) {
      throw new PackError("invalid-format", "Скачанный пакет не совпадает с описанием на сервере");
    }
    return install(json, pack, { url: entry.url, sha256 }, onProgress);
  });
}

/** Устанавливает пакет из файла (.json или .json.gz), например для проверки до выкладки на CDN. */
export function installPackFromFile(file: File, onProgress?: (p: PackProgress) => void): Promise<InstallResult> {
  return serial(async () => {
    onProgress?.({ stage: "verify" });
    const json = await bytesToText(new Uint8Array(await file.arrayBuffer()));
    const pack = parsePack(json);
    return install(json, pack, { url: null, sha256: await sha256Hex(json) }, onProgress);
  });
}

/** Сколько записей дневника ссылается на продукты, которые появились только с этим пакетом. */
export async function countDiaryEntriesForPack(id: string): Promise<number> {
  const pack = (await listInstalledPacks()).find((p) => p.id === id);
  if (!pack || pack.addedIds.length === 0) return 0;
  const db = await appDb();
  let total = 0;
  for (let i = 0; i < pack.addedIds.length; i += 500) {
    const part = pack.addedIds.slice(i, i + 500);
    const res = await db.query(
      `SELECT COUNT(*) AS cnt FROM diary WHERE product_id IN (${part.map(() => "?").join(", ")})`,
      part
    );
    total += Number((res.values?.[0] as { cnt?: number } | undefined)?.cnt ?? 0);
  }
  return total;
}

/**
 * Удаляет пакет: база каталога возвращается к исходной, остальные пакеты
 * накатываются заново. Записи дневника не удаляются — продукты, которых нет в
 * базовом каталоге, будут показаны как «Unknown product», пока пакет не вернут.
 */
export function removePack(id: string, onProgress?: (p: PackProgress) => void): Promise<void> {
  return serial(async () => {
    const installed = await listInstalledPacks();
    if (!installed.some((p) => p.id === id)) return;
    onProgress?.({ stage: "rebuild" });
    await deleteRegistry(id);
    await rebuildCatalog(installed.filter((p) => p.id !== id));
    await deletePackFile(id);
  });
}

// ---------------------------------------------------------------------------
// Пересборка и накатывание
// ---------------------------------------------------------------------------
async function loadPackForReapply(p: InstalledPack, allowNetwork: boolean): Promise<ProductPack | null> {
  const json = await readPackFile(p.id);
  if (json) {
    try {
      const pack = parsePack(json);
      if (pack.version === p.version) return pack;
    } catch (e) {
      console.warn(`[packs] файл пакета ${p.id} повреждён:`, e);
    }
  }
  if (!allowNetwork || !p.url) return null;
  const downloaded = await downloadPack({ url: p.url, sha256: p.sha256 });
  await writePackFile(p.id, downloaded.json);
  return downloaded.pack;
}

/**
 * База каталога -> исходная из assets, затем пакеты по порядку.
 * Пакеты, которые не удалось загрузить, пропускаются (останутся в реестре и
 * докатятся при следующем ensurePacksApplied()).
 */
async function rebuildCatalog(
  packs: InstalledPack[],
  ready: Record<string, ProductPack> = {}
): Promise<Map<string, ImportResult>> {
  await recopyCatalog();
  const results = new Map<string, ImportResult>();
  try {
    for (const p of packs) {
      const pack = ready[p.id] ?? (await loadPackForReapply(p, true).catch(() => null));
      if (!pack) {
        console.warn(`[packs] пакет ${p.id} недоступен — пропускаю`);
        continue;
      }
      results.set(p.id, await importPackIntoCatalog(catalogWriter, pack));
    }
  } finally {
    notifyCatalogChanged();
  }
  return results;
}

let missingInBackground = false;

/**
 * Вызывается при старте (DBProvider): если база каталога не соответствует
 * реестру (перекопирована после обновления приложения, восстановлен бэкап,
 * прерванная установка) — приводит её в соответствие. Пакеты, у которых нет
 * сохранённого файла, докачиваются в фоне, не задерживая запуск.
 */
export function ensurePacksApplied(): Promise<void> {
  return serial(async () => {
    const installed = await listInstalledPacks();
    await initCatalog();
    const applied = await readAppliedPacks(catalogWriter);
    const wanted = installed.map((p) => `${p.id}@${p.version}`);
    if (applied.length === wanted.length && applied.every((t, i) => t === wanted[i])) return;

    const wantedSet = new Set(wanted);
    const extra = applied.some((t) => !wantedSet.has(t)); // в базе есть лишнее — только пересборкой
    const appliedSet = new Set(applied);
    const todo = extra ? installed : installed.filter((p) => !appliedSet.has(`${p.id}@${p.version}`));
    console.info(`[packs] накатываю пакеты: ${todo.map((p) => p.id).join(", ") || "—"}${extra ? " (с пересборкой)" : ""}`);

    if (extra) await recopyCatalog();
    const missing: InstalledPack[] = [];
    try {
      for (const p of todo) {
        const pack = await loadPackForReapply(p, false);
        if (!pack) {
          missing.push(p);
          continue;
        }
        await importPackIntoCatalog(catalogWriter, pack).catch((e) => console.error(`[packs] ${p.id}:`, e));
      }
    } finally {
      notifyCatalogChanged();
    }

    if (missing.length > 0 && !missingInBackground) {
      missingInBackground = true;
      void downloadMissing(missing).finally(() => {
        missingInBackground = false;
      });
    }
  });
}

function downloadMissing(packs: InstalledPack[]): Promise<void> {
  return serial(async () => {
    let changed = false;
    for (const p of packs) {
      try {
        const pack = await loadPackForReapply(p, true);
        if (!pack) continue;
        await importPackIntoCatalog(catalogWriter, pack);
        changed = true;
      } catch (e) {
        console.warn(`[packs] не удалось докачать ${p.id}:`, e);
      }
    }
    if (changed) notifyCatalogChanged();
  });
}
