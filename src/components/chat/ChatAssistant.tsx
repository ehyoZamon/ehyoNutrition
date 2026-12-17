// components/chat/ChatAssistant.tsx
"use client";

// ИИ-помощник: круглая кнопка над нижним меню и шторка чата поверх любой страницы.
// Монтируется внутри BottomNav, поэтому живёт на всех страницах с меню и не
// теряет переписку при переходах.
//
// Ответы приходят от сервера-прокси (chat-proxy, Cloudflare Worker → Claude API),
// адрес — NEXT_PUBLIC_CHAT_URL. Если адрес не задан, работают заготовленные
// ответы (тестовый режим) — удобно для вёрстки без сети.

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import BodyPortal from "@/components/BodyPortal";
import { useBackHandler } from "@/lib/backHandler";
import styles from "./chatAssistant.module.css";

export type ChatRole = "user" | "assistant";
export type ChatMessage = { id: string; role: ChatRole; text: string };
/** Где находится пользователь — уходит модели вместе с вопросом. */
export type ChatContext = { page: string; path: string };

const STORAGE_KEY = "chat_history";
const CHAT_URL = process.env.NEXT_PUBLIC_CHAT_URL ?? "";
const TIMEOUT_MS = 30_000;
const MAX_INPUT = 1000;

// Тексты интерфейса: берутся из messages/*.json → "Chat", а если ключа нет — отсюда
const FALLBACK: Record<"ru" | "en", Record<string, string>> = {
  ru: {
    open: "Открыть ИИ-помощника",
    title: "ИИ-помощник",
    beta: "тест",
    close: "Закрыть",
    clear: "Очистить",
    expand: "Развернуть",
    collapse: "Свернуть",
    placeholder: "Спросите о питании…",
    send: "Отправить",
    greeting:
      "Привет! Я помогу с питанием: оценю рацион, подскажу, чего не хватает, и предложу, что съесть. Спросите что угодно.",
    testMode: "Тестовый режим: ответы пока заготовленные, без ИИ.",
    s1: "Чего мне сегодня не хватает?",
    s2: "Составь рацион на день",
    s3: "Оцени мой рацион за неделю",
    s4: "Как пить больше воды?",
    ctxDiary: "Дневник",
    ctxProducts: "Продукты",
    ctxStatistics: "Статистика",
    ctxVitamins: "Витамины",
    ctxSettings: "Профиль",
    ctxOther: "Приложение",
    context: "Сейчас:",
    typing: "Помощник печатает…",
    error: "Не удалось получить ответ. Проверьте интернет и попробуйте ещё раз.",
    errorLimit: "Слишком много сообщений подряд. Подождите несколько минут.",
    errorBusy: "Помощник сейчас перегружен. Попробуйте чуть позже.",
    disclaimer: "Помощник может ошибаться и не заменяет врача.",
  },
  en: {
    open: "Open AI assistant",
    title: "AI assistant",
    beta: "test",
    close: "Close",
    clear: "Clear",
    expand: "Expand",
    collapse: "Collapse",
    placeholder: "Ask about nutrition…",
    send: "Send",
    greeting:
      "Hi! I can help with your nutrition: review your meals, tell you what is missing and suggest what to eat. Ask me anything.",
    testMode: "Test mode: replies are pre-written, no AI yet.",
    s1: "What am I missing today?",
    s2: "Plan my meals for a day",
    s3: "Review my diet for the week",
    s4: "How can I drink more water?",
    ctxDiary: "Diary",
    ctxProducts: "Foods",
    ctxStatistics: "Statistics",
    ctxVitamins: "Vitamins",
    ctxSettings: "Profile",
    ctxOther: "App",
    context: "Now:",
    typing: "Assistant is typing…",
    error: "Couldn't get a reply. Check your connection and try again.",
    errorLimit: "Too many messages in a row. Please wait a few minutes.",
    errorBusy: "The assistant is busy right now. Please try again later.",
    disclaimer: "The assistant can make mistakes and is not a doctor.",
  },
};

const PAGE_KEYS: [string, string][] = [
  ["/food-diary", "ctxDiary"],
  ["/products", "ctxProducts"],
  ["/statistics", "ctxStatistics"],
  ["/vitamins", "ctxVitamins"],
  ["/settings", "ctxSettings"],
];

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

class ChatError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

/** Ответ помощника: с прокси, а без NEXT_PUBLIC_CHAT_URL — заготовка. */
async function getReply(history: ChatMessage[], context: ChatContext, locale: string): Promise<string> {
  if (!CHAT_URL) return getMockReply(history, context, locale);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(CHAT_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        history: history.slice(-20).map(({ role, text }) => ({ role, text })),
        context,
        locale,
      }),
      signal: ctrl.signal,
    });
    const data = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
    if (!res.ok || typeof data.text !== "string") throw new ChatError(data.error ?? `http_${res.status}`);
    return data.text;
  } finally {
    clearTimeout(timer);
  }
}

// Заготовленные ответы для тестового режима (без сервера)
async function getMockReply(history: ChatMessage[], context: ChatContext, locale: string): Promise<string> {
  await new Promise((r) => setTimeout(r, 700 + Math.random() * 600));
  const q = (history[history.length - 1]?.text ?? "").toLowerCase();
  const ru = locale === "ru";
  if (/рацион|меню|plan|meal/.test(q)) {
    return ru
      ? "Пример рациона на 1800 ккал:\n• Завтрак — овсянка с бананом и орехами (450 ккал)\n• Обед — гречка с курицей и салат (600 ккал)\n• Перекус — йогурт и яблоко (250 ккал)\n• Ужин — рыба с овощами (500 ккал)\n\nКогда подключим ИИ, я подберу продукты из вашей базы и предложу добавить их в дневник."
      : "Sample 1800 kcal plan:\n• Breakfast — oatmeal with banana and nuts (450 kcal)\n• Lunch — buckwheat with chicken and salad (600 kcal)\n• Snack — yogurt and an apple (250 kcal)\n• Dinner — fish with vegetables (500 kcal)\n\nOnce AI is connected, I'll pick foods from your database and offer to add them to your diary.";
  }
  if (/не хватает|missing|дефицит|витамин|vitamin/.test(q)) {
    return ru
      ? `Здесь я буду смотреть ваш дневник (${context.page.toLowerCase()}) и нормы: например, «сегодня мало белка и витамина C — добавьте творог и киви». Сейчас это тестовый ответ.`
      : `Here I'll check your diary (${context.page.toLowerCase()}) against your norms, e.g. "low on protein and vitamin C today — add cottage cheese and kiwi". This is a test reply for now.`;
  }
  if (/недел|week|оцени|review/.test(q)) {
    return ru
      ? "Я посчитаю средние за 7 дней по данным статистики и скажу, что получается хорошо, а что стоит поправить. Пока это тестовый ответ."
      : "I'll take your 7-day averages from Statistics and tell you what's going well and what to adjust. This is a test reply for now.";
  }
  if (/вод|water|пить|drink/.test(q)) {
    return ru
      ? "Несколько простых способов:\n• держите бутылку воды на виду;\n• выпивайте стакан перед каждым приёмом пищи;\n• включите напоминания о воде в профиле."
      : "A few simple tricks:\n• keep a water bottle in sight;\n• drink a glass before every meal;\n• turn on water reminders in Profile.";
  }
  return ru
    ? "Хороший вопрос! В тестовом режиме я отвечаю заготовками. Когда подключим ИИ, здесь будет настоящий ответ с учётом вашего дневника."
    : "Good question! In test mode I reply with templates. Once AI is connected, you'll get a real answer based on your diary.";
}

export default function ChatAssistant() {
  const t = useTranslations("Chat");
  const locale = useLocale();
  const pathname = usePathname() ?? "";
  const L = FALLBACK[locale === "ru" ? "ru" : "en"];
  const tr = (key: string) => (t.has(key) ? t(key) : (L[key] ?? key));

  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const dragStart = useRef<number | null>(null);
  const [dragY, setDragY] = useState(0);

  // Переписка хранится до закрытия приложения (sessionStorage)
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(STORAGE_KEY);
      if (saved) setMessages(JSON.parse(saved) as ChatMessage[]);
    } catch {
      // ignore
    }
  }, []);
  useEffect(() => {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-50)));
    } catch {
      // ignore
    }
  }, [messages]);

  const pageKey = PAGE_KEYS.find(([p]) => pathname === p || pathname.startsWith(`${p}/`))?.[1] ?? "ctxOther";
  const context: ChatContext = { page: tr(pageKey), path: pathname };

  const close = useCallback(() => {
    setOpen(false);
    setExpanded(false);
    setDragY(0);
  }, []);
  useBackHandler(() => {
    close();
    return true;
  }, open);

  // Esc на вебе, фокус в поле при открытии
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    const focus = setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 260);
    return () => {
      window.removeEventListener("keydown", onKey);
      clearTimeout(focus);
    };
  }, [open, close]);

  // Прокрутка к последнему сообщению
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy, open]);

  // Высота поля ввода по содержимому
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [input]);

  const send = async (text: string) => {
    const value = text.trim().slice(0, MAX_INPUT);
    if (!value || busy) return;
    const history = [...messages, { id: newId(), role: "user" as const, text: value }];
    setMessages(history);
    setInput("");
    setError(null);
    setBusy(true);
    try {
      const reply = await getReply(history, context, locale);
      setMessages((m) => [...m, { id: newId(), role: "assistant", text: reply }]);
    } catch (e) {
      const code = e instanceof ChatError ? e.code : "";
      setError(code === "rate_limited" ? "errorLimit" : code === "busy" ? "errorBusy" : "error");
    } finally {
      setBusy(false);
    }
  };

  // Ручка шторки: тап — развернуть/свернуть, свайп вниз — закрыть
  const onHandleDown = (e: React.PointerEvent) => {
    dragStart.current = e.clientY;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onHandleMove = (e: React.PointerEvent) => {
    if (dragStart.current == null) return;
    setDragY(Math.max(0, e.clientY - dragStart.current));
  };
  const onHandleUp = (e: React.PointerEvent) => {
    if (dragStart.current == null) return;
    const dy = e.clientY - dragStart.current;
    dragStart.current = null;
    setDragY(0);
    if (dy > 90) close();
    else if (Math.abs(dy) < 6) setExpanded((v) => !v);
    else if (dy < -40) setExpanded(true);
  };

  const suggestions = [tr("s1"), tr("s2"), tr("s3"), tr("s4")];

  return (
    <>
      <button
        type="button"
        className={styles["fab"]}
        onClick={() => setOpen(true)}
        aria-label={tr("open")}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 3l1.6 4.1L18 8.7l-4.4 1.6L12 14.4l-1.6-4.1L6 8.7l4.4-1.6L12 3zM18.5 14l.9 2.2 2.1.8-2.1.8-.9 2.2-.9-2.2-2.1-.8 2.1-.8.9-2.2zM6 15l.7 1.7 1.8.6-1.8.7L6 19.7l-.7-1.7-1.8-.7 1.8-.6L6 15z"
            fill="currentColor"
          />
        </svg>
      </button>

      {open && (
        <BodyPortal>
          <div className={styles["overlay"]} onClick={close}>
            <div
              className={`${styles["sheet"]} ${expanded ? styles["sheet--expanded"] : ""}`}
              style={dragY ? { transform: `translateY(${dragY}px)`, transition: "none" } : undefined}
              role="dialog"
              aria-modal="true"
              aria-labelledby="chat-title"
              onClick={(e) => e.stopPropagation()}
            >
              <div
                className={styles["handle-area"]}
                onPointerDown={onHandleDown}
                onPointerMove={onHandleMove}
                onPointerUp={onHandleUp}
                onPointerCancel={onHandleUp}
                role="button"
                tabIndex={0}
                aria-label={expanded ? tr("collapse") : tr("expand")}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setExpanded((v) => !v)}
              >
                <span className={styles["handle"]} />
              </div>

              <header className={styles["header"]}>
                <div className={styles["title-wrap"]}>
                  <h2 id="chat-title" className={styles["title"]}>
                    {tr("title")}
                  </h2>
                  <span className={styles["badge"]}>{tr("beta")}</span>
                </div>
                {messages.length > 0 && (
                  <button type="button" className={styles["text-btn"]} onClick={() => setMessages([])}>
                    {tr("clear")}
                  </button>
                )}
                <button type="button" className={styles["icon-btn"]} onClick={close} aria-label={tr("close")}>
                  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                    <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                </button>
              </header>

              <div className={styles["context"]}>
                {tr("context")} <strong>{context.page}</strong>
              </div>

              <div className={styles["list"]} ref={listRef} aria-live="polite">
                <div className={`${styles["msg"]} ${styles["msg--assistant"]}`}>{tr("greeting")}</div>
                <p className={styles["note"]}>{CHAT_URL ? tr("disclaimer") : tr("testMode")}</p>

                {messages.map((m) => (
                  <div key={m.id} className={`${styles["msg"]} ${styles[`msg--${m.role}`]}`}>
                    {m.text}
                  </div>
                ))}

                {busy && (
                  <div className={`${styles["msg"]} ${styles["msg--assistant"]} ${styles["typing"]}`} aria-label={tr("typing")}>
                    <span />
                    <span />
                    <span />
                  </div>
                )}
                {error && <p className={styles["error"]}>{tr(error)}</p>}

                {messages.length === 0 && !busy && (
                  <div className={styles["chips"]}>
                    {suggestions.map((s) => (
                      <button key={s} type="button" className={styles["chip"]} onClick={() => send(s)}>
                        {s}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <form
                className={styles["composer"]}
                onSubmit={(e) => {
                  e.preventDefault();
                  void send(input);
                }}
              >
                <textarea
                  ref={inputRef}
                  className={styles["input"]}
                  value={input}
                  rows={1}
                  maxLength={MAX_INPUT}
                  placeholder={tr("placeholder")}
                  aria-label={tr("placeholder")}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void send(input);
                    }
                  }}
                />
                <button
                  type="submit"
                  className={styles["send"]}
                  disabled={!input.trim() || busy}
                  aria-label={tr("send")}
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M4 12l16-8-6 16-2.5-6.5L4 12z" fill="currentColor" />
                  </svg>
                </button>
              </form>
            </div>
          </div>
        </BodyPortal>
      )}
    </>
  );
}
