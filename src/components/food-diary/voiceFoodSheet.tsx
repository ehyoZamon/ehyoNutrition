// components/food-diary/voiceFoodSheet.tsx
"use client";

// Запись еды голосом: слушаем -> показываем список -> человек проверяет и добавляет.
// Без подтверждения ничего не записывается. Фразу разбирает lib/voiceFood.ts.

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import styles from "@/app/food-diary/foodDiary.module.css";
import { useBackHandler } from "@/lib/backHandler";
import { loadCustomFoods } from "@/lib/customFoods";
import { getCatalogProductsByIds, searchProductHits, type CatalogProduct } from "@/lib/productsIndex";
import { askAssistant } from "@/lib/reminderEvents";
import { listen, SpeechError, type Listening, type SpeechProblem } from "@/lib/speech";
import { replaceFood, understandFood, warmVoice, type VoiceItem, type VoiceMeal, type VoiceResult } from "@/lib/voiceFood";
import { useKeyboardInset } from "./quantitySheet";

const MEALS: VoiceMeal[] = ["breakfast", "lunch", "dinner", "snacks"];
const ASSISTANT = Boolean(process.env.NEXT_PUBLIC_CHAT_URL);
const MAX_GRAMS = 5000;

export type VoiceSave = {
  items: { food: CatalogProduct; grams: number; meal: VoiceMeal | null }[];
  waterMl: number;
  dayShift: -1 | 0 | 1;
};

type Props = {
  /** Куда попадёт еда: «Завтрак · чт, 24 дек.» */
  title?: string;
  /** Приём пищи, если человек не назвал его сам. null — выберет в списке */
  meal: VoiceMeal | null;
  /** Сбор меню: приём пищи и день уже выбраны на предыдущем экране */
  fixed: boolean;
  onClose: () => void;
  onSave: (save: VoiceSave) => Promise<void>;
};

type Stage = "listening" | "thinking" | "typing" | "review";

const MicIcon = ({ size = 24 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
    <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);
const CrossIcon = () => (
  <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true">
    <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  </svg>
);

const stepOf = (item: VoiceItem) => {
  const one = item.servings.find((s) => /^1 (?:шт|яйцо)/.test(s.ru))?.g;
  return one ?? (item.grams <= 50 ? 5 : item.grams < 200 ? 10 : 50);
};

/** Поиск продукта прямо в строке списка. */
function FoodSearch({ initial, onPick }: { initial: string; onPick: (food: CatalogProduct) => void }) {
  const t = useTranslations("FoodDiary");
  const locale = useLocale();
  const [query, setQuery] = useState(initial);
  const [found, setFound] = useState<CatalogProduct[]>([]);

  useEffect(() => {
    if (query.trim().length < 2) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const customFoods = await loadCustomFoods(locale);
        const hits = (await searchProductHits(locale, query, { customFoods, withCategory: false })).slice(0, 6);
        const products = await getCatalogProductsByIds(locale, hits.map((h) => h.id));
        customFoods.forEach((c) => products.set(c.id, c));
        if (!cancelled) setFound(hits.flatMap((h) => products.get(h.id) ?? []));
      } catch (e) {
        console.error("Поиск продукта:", e);
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, locale]);

  return (
    <>
      <input
        type="text"
        className={styles["voice-search"]}
        value={query}
        placeholder={t("searchPlaceholder")}
        aria-label={t("searchPlaceholder")}
        onChange={(e) => setQuery(e.target.value)}
      />
      {(query.trim().length < 2 ? [] : found).map((f) => (
        <button key={f.id} type="button" className={styles["voice-option"]} onClick={() => onPick(f)}>
          <span>{f.name}</span>
          <span className={styles["voice-option-kcal"]}>{t("voiceKcal100", { kcal: f.calories })}</span>
        </button>
      ))}
    </>
  );
}

export default function VoiceFoodSheet({ title, meal: initialMeal, fixed, onClose, onSave }: Props) {
  const t = useTranslations("FoodDiary");
  const locale = useLocale();
  const [stage, setStage] = useState<Stage>("listening");
  const [text, setText] = useState("");
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<SpeechProblem | null>(null);
  const [items, setItems] = useState<VoiceItem[]>([]);
  const [unknown, setUnknown] = useState<string[]>([]);
  const [waterMl, setWaterMl] = useState(0);
  const [dayShift, setDayShift] = useState<VoiceResult["dayShift"]>(0);
  const [meal, setMeal] = useState<VoiceMeal | null>(initialMeal);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const mic = useRef<Listening | null>(null);
  const alive = useRef(true);
  const keyboard = useKeyboardInset(true);

  const close = useCallback(() => {
    mic.current?.cancel();
    onClose();
  }, [onClose]);
  useBackHandler(() => {
    close();
    return true;
  }, true);

  /** append: «Ещё» дописывает к списку, а исправленный текст заменяет его */
  const understand = useCallback(
    async (phrases: string[], append: boolean) => {
      setStage("thinking");
      try {
        const r = await understandFood(phrases, locale);
        if (!alive.current) return;
        setText((old) => (append && old ? `${old}, ${r.text}` : r.text));
        setItems((old) => (append ? [...old, ...r.items] : r.items));
        setUnknown((old) => (append ? [...old, ...r.unknown] : r.unknown));
        setWaterMl((old) => (append ? old + r.waterMl : r.waterMl));
        setDayShift((old) => (append ? old || r.dayShift : r.dayShift));
        // Один приём пищи на всю фразу — просто выбираем его наверху
        const named = Array.from(new Set(r.items.map((i) => i.meal)));
        if (!append && !fixed && named.length === 1 && named[0]) setMeal(named[0]);
        setProblem(null);
        setStage("review");
      } catch (e) {
        console.error("Не удалось разобрать фразу:", e);
        if (alive.current) setStage("review");
      }
    },
    [locale, fixed]
  );

  const start = useCallback(
    (append: boolean) => {
      setProblem(null);
      setDraft("");
      setStage("listening");
      const session = listen(locale, (heard) => alive.current && setDraft(heard));
      mic.current = session;
      session.result
        .then((phrases) => {
          if (alive.current && mic.current === session && phrases.length) void understand(phrases, append);
        })
        .catch((e) => {
          if (!alive.current || mic.current !== session) return;
          if (!(e instanceof SpeechError)) console.error("Микрофон:", e);
          setProblem(e instanceof SpeechError ? e.problem : "unavailable");
        });
    },
    [locale, understand]
  );

  useEffect(() => {
    alive.current = true;
    warmVoice(locale);
    // Отложенный старт: в режиме разработки React монтирует экран дважды
    const timer = setTimeout(() => start(false), 0);
    const onHide = () => document.visibilityState === "hidden" && mic.current?.stop();
    document.addEventListener("visibilitychange", onHide);
    return () => {
      alive.current = false;
      clearTimeout(timer);
      mic.current?.cancel();
      document.removeEventListener("visibilitychange", onHide);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- один раз при открытии
  }, []);

  const type = (value: string) => {
    mic.current?.cancel();
    mic.current = null;
    setProblem(null);
    setDraft(value);
    setStage("typing");
  };

  const patch = (key: string, next: Partial<VoiceItem>) =>
    setItems((list) => list.map((i) => (i.key === key ? { ...i, ...next } : i)));
  const setGrams = (item: VoiceItem, grams: number) =>
    patch(item.key, { grams: Math.min(MAX_GRAMS, Math.max(0, Math.round(grams))), estimated: false });
  const swap = async (item: VoiceItem, food: CatalogProduct) => {
    const next = await replaceFood(item, food);
    setItems((list) => list.map((i) => (i.key === item.key ? next : i)));
    setOpenRow(null);
  };
  const pickUnknown = async (word: string, food: CatalogProduct) => {
    const base = { key: `u-${word}-${food.id}`, food, options: [food], grams: 100, estimated: true, servings: [], meal: null };
    const next = await replaceFood(base, food);
    setItems((list) => [...list, next]);
    setUnknown((list) => list.filter((w) => w !== word));
    setOpenRow(null);
  };

  const kcalOf = (i: VoiceItem) => Math.round((i.food.calories * i.grams) / 100);
  const ready = items.filter((i) => i.grams > 0);
  const kcal = ready.reduce((sum, i) => sum + kcalOf(i), 0);
  // «На завтрак…, на обед…» в одной фразе: у каждой строки свой приём пищи
  const mixed = !fixed && new Set(items.map((i) => i.meal).filter(Boolean)).size > 1;
  const mealOf = (i: VoiceItem) => (mixed ? i.meal ?? meal : meal);

  const save = async () => {
    setSaving(true);
    setSaveError(false);
    try {
      await onSave({
        items: ready.map((i) => ({ food: i.food, grams: i.grams, meal: mealOf(i) })),
        waterMl: fixed ? 0 : waterMl,
        dayShift: fixed ? 0 : dayShift,
      });
    } catch (e) {
      console.error("Не удалось записать:", e);
      setSaveError(true);
      setSaving(false);
    }
  };

  const nothing = stage === "review" && items.length === 0 && waterMl === 0;
  const typed = (e: FormEvent) => {
    e.preventDefault();
    if (draft.trim()) void understand([draft.trim()], false);
  };

  return (
    <div className={`${styles["plan-confirm-overlay"]} ${styles["voice-overlay"]}`} onClick={close}>
      <div
        className={`${styles["planner"]} ${styles["voice"]}`}
        role="dialog"
        aria-modal="true"
        aria-label={t("voiceTitle")}
        style={keyboard ? { marginBottom: keyboard, maxHeight: `calc(100% - ${keyboard + 24}px)` } : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <div className={styles["planner-head"]}>
          <h2 className={styles["planner-title"]}>{title ?? t("voiceTitle")}</h2>
          <button type="button" className={styles["link-btn"]} onClick={close}>
            {t("close")}
          </button>
        </div>

        {(stage === "listening" || stage === "thinking") && (
          <div className={styles["voice-listen"]}>
            <button
              type="button"
              className={styles["voice-mic"]}
              data-on={(stage === "listening" && !problem) || undefined}
              aria-label={problem ? t("voiceRetry") : t("voiceDone")}
              disabled={stage === "thinking"}
              onClick={() => (problem ? start(items.length > 0) : mic.current?.stop())}
            >
              <MicIcon size={36} />
            </button>
            <p className={styles["voice-live"]} aria-live="polite">
              {problem ? t(`voice_${problem}`) : draft || (stage === "thinking" ? t("voiceThinking") : t("voiceListening"))}
            </p>
            {!problem && !draft && stage === "listening" && <p className={styles["voice-example"]}>{t("voiceExample")}</p>}
            <div className={styles["voice-actions"]}>
              {problem ? (
                <button type="button" className={styles["add-button"]} onClick={() => start(items.length > 0)}>
                  {t("voiceRetry")}
                </button>
              ) : (
                <button
                  type="button"
                  className={styles["add-button"]}
                  disabled={!draft || stage === "thinking"}
                  onClick={() => mic.current?.stop()}
                >
                  {t("voiceDone")}
                </button>
              )}
              {items.length > 0 ? (
                <button
                  type="button"
                  className={styles["link-btn"]}
                  onClick={() => {
                    mic.current?.cancel();
                    mic.current = null;
                    setProblem(null);
                    setStage("review");
                  }}
                >
                  {t("voiceBack")}
                </button>
              ) : (
                <button type="button" className={styles["link-btn"]} onClick={() => type(draft)}>
                  {t("voiceType")}
                </button>
              )}
            </div>
            <p className={styles["voice-note"]}>{t("voicePrivacy")}</p>
          </div>
        )}

        {stage === "typing" && (
          <form className={styles["voice-type"]} onSubmit={typed}>
            <textarea
              autoFocus
              rows={3}
              maxLength={300}
              className={styles["voice-text"]}
              value={draft}
              placeholder={t("voiceExample")}
              aria-label={t("voiceType")}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button type="submit" className={styles["add-button"]} disabled={!draft.trim()}>
              {t("voiceParse")}
            </button>
          </form>
        )}

        {stage === "review" && (
          <>
            <div className={styles["planner-body"]}>
              <p className={styles["voice-said"]}>
                {t("voiceSaid", { text })}{" "}
                <button type="button" className={styles["link-btn"]} onClick={() => type(text)}>
                  {t("voiceEdit")}
                </button>
              </p>

              {!fixed && !mixed && items.length > 0 && (
                <div className={styles["segments"]}>
                  {MEALS.map((m) => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={meal === m}
                      className={`${styles["segment"]} ${styles["voice-meal"]} ${meal === m ? styles["segment--active"] : ""}`}
                      onClick={() => setMeal(m)}
                    >
                      {t(`meals.${m}`)}
                    </button>
                  ))}
                </div>
              )}
              {!fixed && dayShift !== 0 && (
                <p className={styles["mode-hint"]}>
                  {t(dayShift < 0 ? "voiceYesterday" : "voiceTomorrow")}{" "}
                  <button type="button" className={styles["link-btn"]} onClick={() => setDayShift(0)}>
                    {t("voiceToday")}
                  </button>
                </p>
              )}

              {items.map((item, n) => (
                <div key={item.key} className={styles["voice-item"]}>
                  {mixed && mealOf(item) !== (n > 0 ? mealOf(items[n - 1]) : undefined) && mealOf(item) && (
                    <p className={styles["planner-label"]}>{t(`meals.${mealOf(item)!}`)}</p>
                  )}
                  <div className={styles["voice-row"]}>
                    <button
                      type="button"
                      className={styles["voice-name"]}
                      aria-expanded={openRow === item.key}
                      onClick={() => setOpenRow(openRow === item.key ? null : item.key)}
                    >
                      {item.food.name}
                      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                        <path d="M2.5 4.5L6 8l3.5-3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className={styles["icon-btn"]}
                      aria-label={`${t("voiceRemove")}: ${item.food.name}`}
                      onClick={() => setItems((list) => list.filter((i) => i.key !== item.key))}
                    >
                      <CrossIcon />
                    </button>
                  </div>
                  <div className={styles["voice-row"]}>
                    <button
                      type="button"
                      className={styles["voice-step"]}
                      aria-label={t("voiceLess")}
                      onClick={() => setGrams(item, Math.max(1, item.grams - stepOf(item)))}
                    >
                      −
                    </button>
                    <label className={styles["voice-grams"]}>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={item.grams || ""}
                        aria-label={`${item.food.name}, ${t("gramUnit")}`}
                        onChange={(e) => setGrams(item, Number(e.target.value.replace(/\D/g, "").slice(0, 4)))}
                      />
                      {t("gramUnit")}
                    </label>
                    <button
                      type="button"
                      className={styles["voice-step"]}
                      aria-label={t("voiceMore")}
                      onClick={() => setGrams(item, item.grams + stepOf(item))}
                    >
                      +
                    </button>
                    <span className={styles["voice-kcal"]}>
                      {item.estimated && <small>{t("voiceEstimated")}</small>}
                      {t("voiceKcal", { kcal: kcalOf(item) })}
                    </span>
                  </div>

                  {openRow === item.key && (
                    <div className={styles["voice-more"]}>
                      {item.servings.length > 0 && (
                        <div className={styles["mode-chips"]}>
                          {item.servings.map((s) => (
                            <button
                              key={s.en}
                              type="button"
                              aria-pressed={item.grams === s.g}
                              className={`${styles["mode-chip"]} ${item.grams === s.g ? styles["mode-chip--active"] : ""}`}
                              onClick={() => setGrams(item, s.g)}
                            >
                              {locale === "ru" ? s.ru : s.en}
                            </button>
                          ))}
                        </div>
                      )}
                      {item.options.length > 1 && <p className={styles["planner-label"]}>{t("voiceOther")}</p>}
                      {item.options
                        .filter((o) => o.id !== item.food.id)
                        .slice(0, 4)
                        .map((o) => (
                          <button key={o.id} type="button" className={styles["voice-option"]} onClick={() => void swap(item, o)}>
                            <span>{o.name}</span>
                            <span className={styles["voice-option-kcal"]}>{t("voiceKcal100", { kcal: o.calories })}</span>
                          </button>
                        ))}
                      <FoodSearch initial="" onPick={(f) => void swap(item, f)} />
                    </div>
                  )}
                </div>
              ))}

              {waterMl > 0 && !fixed && (
                <div className={`${styles["voice-item"]} ${styles["voice-row"]}`}>
                  <span className={styles["voice-name"]}>{t("voiceWater", { ml: waterMl })}</span>
                  <button type="button" className={styles["icon-btn"]} aria-label={t("voiceRemove")} onClick={() => setWaterMl(0)}>
                    <CrossIcon />
                  </button>
                </div>
              )}

              {unknown.map((word) => (
                <div key={word} className={styles["voice-item"]}>
                  <div className={styles["voice-row"]}>
                    <span className={styles["voice-lost"]}>{t("voiceUnknown", { word })}</span>
                    <button
                      type="button"
                      className={styles["soft-btn"]}
                      onClick={() => setOpenRow(openRow === `?${word}` ? null : `?${word}`)}
                    >
                      {t("voiceFind")}
                    </button>
                    <button
                      type="button"
                      className={styles["icon-btn"]}
                      aria-label={`${t("voiceRemove")}: ${word}`}
                      onClick={() => setUnknown((list) => list.filter((w) => w !== word))}
                    >
                      <CrossIcon />
                    </button>
                  </div>
                  {openRow === `?${word}` && (
                    <div className={styles["voice-more"]}>
                      <FoodSearch initial={word} onPick={(f) => void pickUnknown(word, f)} />
                    </div>
                  )}
                </div>
              ))}

              {nothing && unknown.length === 0 && <p className={styles["mode-hint"]}>{t("voiceNothing")}</p>}
              {ASSISTANT && !fixed && (nothing || unknown.length > 0) && (
                <button
                  type="button"
                  className={styles["link-btn"]}
                  onClick={() => {
                    close();
                    askAssistant(t("voiceAskText", { text }));
                  }}
                >
                  {t("voiceAsk")}
                </button>
              )}
            </div>

            <div className={styles["planner-footer"]}>
              {saveError && (
                <p className={styles["planner-error"]} role="alert">
                  {t("voiceSaveError")}
                </p>
              )}
              <div className={styles["voice-footer"]}>
                <button type="button" className={styles["voice-again"]} aria-label={t("voiceAddMore")} onClick={() => start(!nothing)}>
                  <MicIcon />
                </button>
                <button
                  type="button"
                  className={styles["add-button"]}
                  disabled={saving || (ready.length === 0 && (fixed || waterMl === 0))}
                  onClick={() => void save()}
                >
                  {ready.length > 0 ? t("voiceSave", { kcal }) : t("voiceSaveWater")}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
