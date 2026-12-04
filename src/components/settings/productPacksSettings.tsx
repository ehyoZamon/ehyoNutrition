// components/settings/productPacksSettings.tsx
// Экран «Пакеты продуктов» в /settings: какие пакеты есть на CDN, какие установлены,
// установка (с прогрессом), обновление, удаление, установка из файла.
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import styles from "./productPacksSettings.module.css";
import {
  PACKS_INDEX_URL,
  PackError,
  countDiaryEntriesForPack,
  fetchPackIndex,
  installPackFromCdn,
  installPackFromFile,
  listInstalledPacks,
  localized,
  removePack,
  type InstallResult,
  type InstalledPack,
  type PackIndexEntry,
  type PackProgress,
} from "@/lib/catalog/packs";

// Кнопка «Установить из файла» (ручная установка .json/.json.gz — удобно для
// проверки пакета до выкладки на сервер). Пользователям не показываем.
const SHOW_FILE_IMPORT = false;

type Busy = { id: string; progress: PackProgress | null } | null;
type Status = { kind: "ok" | "error"; text: string } | null;
type Confirm = { pack: InstalledPack; diaryCount: number } | null;

const formatSize = (bytes: number, locale: string) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} ${locale === "ru" ? "МБ" : "MB"}`
    : `${Math.max(1, Math.round(bytes / 1024))} ${locale === "ru" ? "КБ" : "KB"}`;

export default function ProductPacksSettings() {
  const t = useTranslations("ProductPacks");
  const locale = useLocale();

  const [installed, setInstalled] = useState<InstalledPack[] | null>(null);
  const [available, setAvailable] = useState<PackIndexEntry[] | null>(null);
  const [indexFailed, setIndexFailed] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [status, setStatus] = useState<Status>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const reloadInstalled = useCallback(async () => {
    try {
      setInstalled(await listInstalledPacks());
    } catch (e) {
      console.error("[packs] список установленных:", e);
      setInstalled([]);
    }
  }, []);

  const reloadIndex = useCallback(async () => {
    if (!PACKS_INDEX_URL) {
      setAvailable([]);
      return;
    }
    setIndexFailed(false);
    try {
      setAvailable(await fetchPackIndex());
    } catch (e) {
      console.warn("[packs] индекс CDN:", e);
      setIndexFailed(true);
      setAvailable([]);
    }
  }, []);

  useEffect(() => {
    reloadInstalled();
    reloadIndex();
  }, [reloadInstalled, reloadIndex]);

  const errorText = (e: unknown) => {
    if (!(e instanceof PackError)) return t("errorGeneric");
    switch (e.code) {
      case "network":
        return t("errorNetwork");
      case "checksum":
        return t("errorChecksum");
      case "too-new":
        return t("errorTooNew");
      case "conflict":
        return t("errorConflict", { details: e.message.replace(/^[^:]*:\s*/, "") });
      case "storage":
        return t("errorStorage");
      default:
        return t("errorInvalid");
    }
  };

  const run = async (id: string, task: (onProgress: (p: PackProgress) => void) => Promise<InstallResult | void>) => {
    setBusy({ id, progress: null });
    setStatus(null);
    try {
      const result = await task((progress) => setBusy({ id, progress }));
      setStatus({
        kind: "ok",
        text: result
          ? t("installDone", { added: result.addedIds.length, updated: result.updated })
          : t("removeDone"),
      });
    } catch (e) {
      console.error("[packs]", e);
      setStatus({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(null);
      reloadInstalled();
    }
  };

  const progressText = (p: PackProgress | null) => {
    if (!p) return t("verifying");
    switch (p.stage) {
      case "download":
        return t("downloading", {
          percent: p.total ? `${Math.min(100, Math.round((p.loaded / p.total) * 100))}%` : formatSize(p.loaded, locale),
        });
      case "verify":
        return t("verifying");
      case "import":
        return t("importing");
      case "rebuild":
        return t("rebuilding");
    }
  };

  const askRemove = async (pack: InstalledPack) => {
    const diaryCount = await countDiaryEntriesForPack(pack.id).catch(() => 0);
    setConfirm({ pack, diaryCount });
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // тот же файл можно выбрать повторно
    if (file) run("__file__", (onProgress) => installPackFromFile(file, onProgress));
  };

  const installedById = new Map((installed ?? []).map((p) => [p.id, p]));
  const isBusy = busy !== null;

  return (
    <div className={styles["section"]}>
      <p className={styles["hint"]}>{t("packsHint")}</p>

      {/* ---------- На CDN ---------- */}
      {PACKS_INDEX_URL && (
        <>
          <h3 className={styles["group-title"]}>{t("available")}</h3>
          {available === null ? (
            <div className={styles["spinner"]} aria-hidden="true" />
          ) : indexFailed ? (
            <div className={styles["row"]}>
              <p className={styles["error"]}>{t("indexError")}</p>
              <button type="button" className={styles["btn"]} onClick={reloadIndex} disabled={isBusy}>
                {t("retry")}
              </button>
            </div>
          ) : available.length === 0 ? (
            <p className={styles["muted"]}>{t("noneAvailable")}</p>
          ) : (
            available.map((entry) => {
              const have = installedById.get(entry.id);
              const upToDate = have?.version === entry.version;
              const mine = busy?.id === entry.id;
              return (
                <div key={entry.id} className={styles["card"]}>
                  <div className={styles["card-text"]}>
                    <span className={styles["card-title"]}>{localized(entry.title, locale)}</span>
                    {entry.description && (
                      <span className={styles["card-desc"]}>{localized(entry.description, locale)}</span>
                    )}
                    <span className={styles["card-meta"]}>
                      {t("products", { count: entry.productCount })} · {formatSize(entry.size, locale)} ·{" "}
                      {t("version", { version: entry.version })}
                    </span>
                    {mine && <span className={styles["progress"]}>{progressText(busy.progress)}</span>}
                  </div>
                  {upToDate ? (
                    <span className={styles["badge"]}>{t("upToDate")}</span>
                  ) : (
                    <button
                      type="button"
                      className={`${styles["btn"]} ${styles["btn-primary"]}`}
                      disabled={isBusy}
                      onClick={() => run(entry.id, (onProgress) => installPackFromCdn(entry, onProgress))}
                    >
                      {have ? t("update") : t("install")}
                    </button>
                  )}
                </div>
              );
            })
          )}
        </>
      )}

      {/* ---------- Установленные ---------- */}
      <h3 className={styles["group-title"]}>{t("installed")}</h3>
      {installed === null ? (
        <div className={styles["spinner"]} aria-hidden="true" />
      ) : installed.length === 0 ? (
        <p className={styles["muted"]}>{t("noneInstalled")}</p>
      ) : (
        installed.map((pack) => (
          <div key={pack.id} className={styles["card"]}>
            <div className={styles["card-text"]}>
              <span className={styles["card-title"]}>{localized(pack.title, locale)}</span>
              <span className={styles["card-meta"]}>
                {t("products", { count: pack.productCount })} · {t("version", { version: pack.version })}
              </span>
              {busy?.id === pack.id && <span className={styles["progress"]}>{progressText(busy.progress)}</span>}
            </div>
            <button type="button" className={styles["btn"]} disabled={isBusy} onClick={() => askRemove(pack)}>
              {t("remove")}
            </button>
          </div>
        ))
      )}

      {SHOW_FILE_IMPORT && (
        <>
          <button
            type="button"
            className={styles["btn"]}
            disabled={isBusy}
            onClick={() => fileRef.current?.click()}
          >
            {busy?.id === "__file__" ? progressText(busy.progress) : t("fromFile")}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,.gz,application/json,application/gzip"
            className={styles["file-input"]}
            tabIndex={-1}
            aria-hidden="true"
            onChange={handleFile}
          />
        </>
      )}

      {status && (
        <p
          className={status.kind === "ok" ? styles["ok"] : styles["error"]}
          role={status.kind === "ok" ? "status" : "alert"}
        >
          {status.text}
        </p>
      )}

      {/* Подтверждение удаления */}
      {confirm && (
        <div className={styles["confirm"]} role="alertdialog" aria-modal="true">
          <p className={styles["confirm-text"]}>
            {confirm.diaryCount > 0
              ? t("removeConfirmDiary", { title: localized(confirm.pack.title, locale), count: confirm.diaryCount })
              : t("removeConfirm", { title: localized(confirm.pack.title, locale) })}
          </p>
          <div className={styles["confirm-actions"]}>
            <button type="button" className={styles["btn"]} onClick={() => setConfirm(null)}>
              {t("cancel")}
            </button>
            <button
              type="button"
              className={`${styles["btn"]} ${styles["btn-danger"]}`}
              onClick={() => {
                const pack = confirm.pack;
                setConfirm(null);
                run(pack.id, (onProgress) => removePack(pack.id, onProgress));
              }}
            >
              {t("confirmRemove")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}