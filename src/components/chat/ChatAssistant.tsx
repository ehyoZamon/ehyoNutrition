// components/chat/ChatAssistant.tsx
"use client";

// Круглая кнопка помощника над нижним меню. Монтируется внутри BottomNav,
// поэтому живёт на всех страницах с меню и не теряет переписку при переходах.
//
// Сам чат (ChatSheet) и всё, что ему нужно, загружаются при первом открытии:
// на скорость запуска приложения помощник не влияет.

import { ASK_ASSISTANT_EVENT } from "@/lib/reminderEvents";
import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { useLocale } from "next-intl";
import { midSentence, useNutrientName } from "@/lib/useNutrientName";
import styles from "./chatAssistant.module.css";

const loadSheet = () => import("./ChatSheet");
const ChatSheet = dynamic(loadSheet, { ssr: false });

const TEXT = {
  ru: {
    open: "Открыть ИИ-помощника",
    unread: "есть новый ответ",
    dismiss: "Скрыть подсказку",
    letter: "Готово письмо о твоей неделе. Прочитать?",
    low: (n: string) => `На этой неделе мало: ${n}. Подобрать, что съесть?`,
    askLow: (n: string) => `На этой неделе у меня мало: ${n}. Что мне съесть сегодня, чтобы это исправить?`,
    over: (n: string) => `Сегодня многовато: ${n}. Разобраться?`,
    askOver: (n: string) => `Сегодня у меня выше безопасного предела: ${n}. Из-за чего это и что делать?`,
  },
  en: {
    open: "Open AI assistant",
    unread: "new reply",
    dismiss: "Hide the tip",
    letter: "Your weekly letter is ready. Read it?",
    low: (n: string) => `Low this week: ${n}. Want ideas on what to eat?`,
    askLow: (n: string) => `I'm low this week on ${n}. What should I eat today to fix it?`,
    over: (n: string) => `A lot today: ${n}. Shall we look into it?`,
    askOver: (n: string) => `Today I'm above the safe limit for ${n}. What caused it and what should I do?`,
  },
};

const TIP_KEY = "assistant_tip_day";
const TIP_DELAY_MS = 6_000;
const TIP_VISIBLE_MS = 12_000;

/** question — что спросить при нажатии; null — просто открыть чат */
type Tip = { text: string; question: string | null };

export default function ChatAssistant() {
  const locale = useLocale();
  const L = TEXT[locale === "ru" ? "ru" : "en"];
  const pathname = usePathname() ?? "";
  const nutrientName = useNutrientName();

  const [mounted, setMounted] = useState(false); // чат уже открывали — держим его, чтобы ответ пришёл и в закрытый
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState<string | null>(null);
  const [unread, setUnread] = useState(false);
  const [tip, setTip] = useState<Tip | null>(null);

  const openChat = (ask: string | null = null) => {
    setQuestion(ask);
    setMounted(true);
    setOpen(true);
    setUnread(false);
    setTip(null);
  };
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    const onAsk = (e: Event) => openChat((e as CustomEvent<string>).detail);
    window.addEventListener(ASK_ASSISTANT_EVENT, onAsk);
    return () => window.removeEventListener(ASK_ASSISTANT_EVENT, onAsk);
  }, []);
  const onReplyWhileClosed = useCallback(() => setUnread(true), []);
  const onQuestionTaken = useCallback(() => setQuestion(null), []);

  // Раз в день помощник сам замечает что-то важное в дневнике. Считается на
  // телефоне, без ИИ и интернета, когда экран уже спокоен.
  const onDiary = pathname.startsWith("/food-diary");
  useEffect(() => {
    if (!onDiary || open) return;
    const today = new Date().toDateString();
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        if (localStorage.getItem(TIP_KEY) === today) return;
        const { buildWeeklyLetter, isLetterRead, loadInsight, localHint } = await import("@/lib/assistant/diaryInsight");
        if (!isLetterRead() && (await buildWeeklyLetter(locale))) {
          if (cancelled) return;
          localStorage.setItem(TIP_KEY, today);
          setTip({ text: L.letter, question: null });
          return;
        }
        const hint = localHint(await loadInsight(locale));
        if (cancelled || (hint.kind !== "low" && hint.kind !== "over")) return;
        const name = midSentence(nutrientName({ id: hint.slug, slug: hint.slug, name: hint.slug }));
        localStorage.setItem(TIP_KEY, today);
        setTip(
          hint.kind === "low"
            ? { text: L.low(name), question: L.askLow(name) }
            : { text: L.over(name), question: L.askOver(name) }
        );
      } catch (e) {
        console.error("[assistant] tip:", e);
      }
    }, TIP_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- раз за открытие дневника
  }, [onDiary, open, locale]);

  // Подсказка прячется сама, на какой бы странице человек ни был
  useEffect(() => {
    if (!tip) return;
    const timer = setTimeout(() => setTip(null), TIP_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [tip]);

  return (
    <>
      {tip && !open && (
        <div className={styles["tip"]} role="status">
          <button type="button" className={styles["tip-text"]} onClick={() => openChat(tip.question)}>
            {tip.text}
          </button>
          <button type="button" className={styles["tip-close"]} onClick={() => setTip(null)} aria-label={L.dismiss}>
            <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true">
              <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      )}
      <button
        type="button"
        className={styles["fab"]}
        onPointerDown={() => void loadSheet()}
        onClick={() => openChat()}
        aria-label={unread ? `${L.open}: ${L.unread}` : L.open}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 3l1.6 4.1L18 8.7l-4.4 1.6L12 14.4l-1.6-4.1L6 8.7l4.4-1.6L12 3zM18.5 14l.9 2.2 2.1.8-2.1.8-.9 2.2-.9-2.2-2.1-.8 2.1-.8.9-2.2zM6 15l.7 1.7 1.8.6-1.8.7L6 19.7l-.7-1.7-1.8-.7 1.8-.6L6 15z"
            fill="currentColor"
          />
        </svg>
        {unread && <span className={styles["fab-dot"]} />}
      </button>

      {mounted && (
        <ChatSheet
          open={open}
          pathname={pathname}
          question={question}
          onQuestionTaken={onQuestionTaken}
          onClose={close}
          onReplyWhileClosed={onReplyWhileClosed}
        />
      )}
    </>
  );
}
