// components/chat/ChatSheet.tsx
"use client";

// Шторка чата с помощником. Думает и действует lib/assistant/agent.ts, здесь —
// только экран: переписка, карточки сделанного с «Отменить», память и согласие
// на передачу данных дневника.

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocale } from "next-intl";
import { format } from "date-fns";
import { ru, enUS } from "date-fns/locale";
import BodyPortal from "@/components/BodyPortal";
import { usePageTransition } from "@/components/pageTransition/PageTransition";
import { useBackHandler } from "@/lib/backHandler";
import { midSentence, useNutrientName } from "@/lib/useNutrientName";
import { AnalyticsEvent, track } from "@/lib/analytics";
import { openDiaryDate } from "@/lib/reminderEvents";
import { ChatError, askAssistant, isChatConfigured } from "@/lib/assistant/agent";
import { isSpeechAvailable, listen, type Listening } from "@/lib/speech";
import {
  buildWeeklyLetter,
  isLetterRead,
  loadInsight,
  localHint,
  markLetterRead,
  type LocalHint,
  type WeeklyLetter,
} from "@/lib/assistant/diaryInsight";
import { loadMemory, removeMemory, type MemoryItem, type MemoryKind } from "@/lib/assistant/memory";
import type { ActionCard } from "@/lib/assistant/tools";
import styles from "./chatAssistant.module.css";

type Card = Omit<ActionCard, "undo"> & { undone?: boolean };
type Message = {
  id: string;
  role: "user" | "assistant";
  text: string;
  cards?: Card[];
  actions?: string[];
  /** Письмо о неделе: составлено на телефоне из дневника. suggest — кнопка с готовым вопросом под ним */
  letter?: { suggest?: string };
};
type Consent = "full" | "none" | null;

const STORAGE_KEY = "assistant_chat";
// Состав сводки изменился (активность, беременность, история веса) — спрашиваем заново
const CONSENT_KEY = "assistant_consent_2";
const MAX_INPUT = 1000;
const MAX_STORED = 40;

const ru_ = (n: number, one: string, few: string, many: string) => {
  const a = n % 10;
  const b = n % 100;
  return `${n} ${a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many}`;
};
const en_ = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const TEXT = {
  ru: {
    title: "ИИ-помощник",
    close: "Закрыть",
    clear: "Очистить",
    memory: "Память",
    back: "Назад",
    expand: "Развернуть",
    collapse: "Свернуть",
    placeholder: "Спроси или расскажи, что съел…",
    dictate: "Продиктовать",
    listening: "Слушаю…",
    notHeard: "Не расслышал. Попробуй ещё раз",
    send: "Отправить",
    stop: "Остановить",
    disclaimer: "Помощник может ошибаться и не заменяет врача.",
    notConfigured: "Помощник не подключён: не задан адрес NEXT_PUBLIC_CHAT_URL.",
    hello: (name: string) => (name ? `Привет, ${name}! ` : "Привет! "),
    hints: {
      empty: () => "Дневник пока пуст. Расскажи, что ты сегодня ел, — я сам всё запишу. Или давай составлю план на завтра.",
      nothingToday: (n: string | null) =>
        `Сегодня записей ещё нет. Расскажи, что ты ел, — запишу.${n ? ` И заметка на сегодня: на неделе маловато, смотри: ${n}.` : ""}`,
      over: (n: string) => `Сегодня многовато: ${n} — выше безопасного предела. Могу сказать, из-за чего.`,
      low: (n: string, p: number) => `Посмотрел твою неделю. Больше всего не хватает: ${n}, в среднем ${p}% нормы. Поправим?`,
      good: () => "Посмотрел твою неделю — основа хорошая. Чем помочь сегодня?",
    },
    noData: "Доступа к дневнику у меня нет, поэтому отвечаю в общих чертах. Включить его можно в «Памяти».",
    chips: {
      missing: "Чего мне сегодня не хватает?",
      planTomorrow: "Составь план на завтра",
      planWeek: "Составь план на неделю",
      week: "Оцени мой рацион за неделю",
      month: "Что изменилось за месяц?",
      dinner: "Что съесть на ужин?",
      log: "Запиши: 2 яйца и чай на завтрак",
      fiber: "Где больше всего клетчатки?",
    },
    status: {
      thinking: "Думаю…",
      waiting: "Много вопросов сразу, секунду…",
      diary_report: "Листаю дневник…",
      find_foods: "Ищу продукты…",
      plan_foods: "Подбираю продукты…",
      save_plan: "Записываю план…",
      clear_plan: "Убираю план…",
      log_food: "Записываю в дневник…",
      delete_entries: "Удаляю записи…",
      log_water: "Записываю воду…",
      log_weight: "Записываю вес…",
      shopping_list: "Собираю список покупок…",
      remember: "Запоминаю…",
      forget: "Обновляю память…",
    } as Record<string, string>,
    errors: {
      network: "Нет связи. Проверь интернет и попробуй ещё раз.",
      timeout: "Ответ идёт слишком долго. Попробуй ещё раз.",
      rate_limited: "Слишком много сообщений подряд. Подожди несколько минут.",
      busy: "Помощник сейчас перегружен. Попробуй через минуту.",
      day_limit: "На сегодня запас ответов закончился. Попробуй позже, а дневник и план работают как обычно.",
      other: "Не получилось ответить. Попробуй ещё раз.",
    } as Record<string, string>,
    letter: {
      title: (range: string) => `Письмо о твоей неделе, ${range}`,
      facts: (days: number, kcal: string) => `Записи есть за ${ru_(days, "день", "дня", "дней")} из 7, в среднем ${kcal} ккал в день.`,
      better: "Стало лучше",
      worse: "Стало меньше, чем неделей раньше",
      low: "Чего не хватало",
      ofNorm: "нормы",
      allGood: "Всего хватало, так держать.",
      goal: "Одна цель на эту неделю",
      goalText: (n: string, foods: string) => `${n}. Проще всего добавить: ${foods}.`,
      suggest: (n: string) => `Составь план на неделю, чтобы хватало: ${n}`,
    },
    retry: "Повторить",
    doneWithoutText: "Готово, записал.",
    card: {
      plan: (n: number) => `План записан: ${ru_(n, "день", "дня", "дней")}`,
      diary: (n: number) => `Записано в дневник: ${ru_(n, "продукт", "продукта", "продуктов")}`,
      water: (n: number) => `Вода: +${n} мл`,
      weight: () => "Вес записан",
      memory: () => "Запомнил",
      removed: () => "Удалено",
    },
    open: "Посмотреть",
    undo: "Отменить",
    undone: "Отменено",
    kcal: "ккал",
    gram: "г",
    meals: { breakfast: "Завтрак", lunch: "Обед", dinner: "Ужин", snacks: "Перекусы" } as Record<string, string>,
    consentTitle: "Сначала договоримся о данных",
    consent: [
      "Чтобы отвечать по делу, я отправляю ИИ-сервису твой вопрос и сводку: что ты ел, калории и нутриенты, пол, возраст, рост, вес и его историю, активность, беременность или кормление, если они указаны, и то, что ты просил запомнить.",
      "Имя и дату рождения я не отправляю. Память хранится только на телефоне. Подробнее — в Настройках, «Политика конфиденциальности».",
    ],
    allow: "Разрешить",
    deny: "Без доступа к дневнику",
    memoryIntro: "Это я учитываю в каждом ответе. Лишнее можно удалить.",
    memoryEmpty: "Пока ничего. Расскажи, чего ты не ешь, что любишь или к чему идёшь, — и я запомню.",
    kinds: {
      avoid: "Не предлагать",
      like: "Нравится",
      goal: "Цели",
      habit: "Привычки",
      note: "Другое",
    } as Record<MemoryKind, string>,
    remove: "Удалить",
    excluded: "Исключаю продукты со словами",
    access: "Доступ к дневнику",
    accessHint: "Сводка дневника и память уходят ИИ-сервису вместе с вопросом.",
    pages: { diary: "Дневник", products: "Продукты", statistics: "Статистика", vitamins: "Витамины", settings: "Профиль", other: "Приложение" },
  },
  en: {
    title: "AI assistant",
    close: "Close",
    clear: "Clear",
    memory: "Memory",
    back: "Back",
    expand: "Expand",
    collapse: "Collapse",
    placeholder: "Ask or log food…",
    dictate: "Dictate",
    listening: "Listening…",
    notHeard: "Didn't catch that. Try again",
    send: "Send",
    stop: "Stop",
    disclaimer: "The assistant can make mistakes and is not a doctor.",
    notConfigured: "The assistant is not connected: NEXT_PUBLIC_CHAT_URL is not set.",
    hello: (name: string) => (name ? `Hi, ${name}! ` : "Hi! "),
    hints: {
      empty: () => "Your diary is empty so far. Tell me what you ate today and I'll write it down. Or let me plan tomorrow for you.",
      nothingToday: (n: string | null) =>
        `Nothing logged today yet. Tell me what you ate and I'll write it down.${n ? ` A note for today: low this week — ${n}.` : ""}`,
      over: (n: string) => `A lot today: ${n} is above the safe limit. I can tell you what caused it.`,
      low: (n: string, p: number) => `I looked at your week. The biggest gap is ${n}: ${p}% of the norm on average. Shall we fix it?`,
      good: () => "I looked at your week — a solid base. How can I help today?",
    },
    noData: "Diary access is off, so my answers are general. You can turn it on in Memory.",
    chips: {
      missing: "What am I missing today?",
      planTomorrow: "Plan tomorrow for me",
      planWeek: "Plan my week",
      week: "Review my diet for the week",
      month: "What changed over the month?",
      dinner: "What should I have for dinner?",
      log: "Log 2 eggs and tea for breakfast",
      fiber: "Which foods have the most fiber?",
    },
    status: {
      thinking: "Thinking…",
      waiting: "A lot of questions at once, one moment…",
      diary_report: "Reading your diary…",
      find_foods: "Looking for foods…",
      plan_foods: "Picking foods…",
      save_plan: "Saving the plan…",
      clear_plan: "Clearing the plan…",
      log_food: "Writing to the diary…",
      delete_entries: "Deleting entries…",
      log_water: "Logging water…",
      log_weight: "Saving your weight…",
      shopping_list: "Making the shopping list…",
      remember: "Remembering…",
      forget: "Updating memory…",
    } as Record<string, string>,
    errors: {
      network: "No connection. Check the internet and try again.",
      timeout: "This is taking too long. Please try again.",
      rate_limited: "Too many messages in a row. Please wait a few minutes.",
      busy: "The assistant is busy. Try again in a minute.",
      day_limit: "No more answers left for today. Try later; the diary and plan work as usual.",
      other: "Couldn't reply. Please try again.",
    } as Record<string, string>,
    letter: {
      title: (range: string) => `A letter about your week, ${range}`,
      facts: (days: number, kcal: string) => `You logged ${days} of 7 days, ${kcal} kcal a day on average.`,
      better: "Got better",
      worse: "Lower than the week before",
      low: "What was missing",
      ofNorm: "of the norm",
      allGood: "You got enough of everything. Keep going.",
      goal: "One goal for this week",
      goalText: (n: string, foods: string) => `${n}. The easiest foods to add: ${foods}.`,
      suggest: (n: string) => `Plan my week so that I get enough of this: ${n}`,
    },
    retry: "Retry",
    doneWithoutText: "Done, saved.",
    card: {
      plan: (n: number) => `Plan saved: ${en_(n, "day", "days")}`,
      diary: (n: number) => `Added to the diary: ${en_(n, "food", "foods")}`,
      water: (n: number) => `Water: +${n} ml`,
      weight: () => "Weight saved",
      memory: () => "Remembered",
      removed: () => "Removed",
    },
    open: "View",
    undo: "Undo",
    undone: "Undone",
    kcal: "kcal",
    gram: "g",
    meals: { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snacks: "Snacks" } as Record<string, string>,
    consentTitle: "First, about your data",
    consent: [
      "To give useful answers, I send an AI service your question and a summary: what you ate, calories and nutrients, gender, age, height, weight and its history, activity, pregnancy or breastfeeding if you set them, and what you asked me to remember.",
      "I don't send your name or date of birth. Memory is stored only on your phone. More in Settings, Privacy policy.",
    ],
    allow: "Allow",
    deny: "Without diary access",
    memoryIntro: "I take this into account in every answer. Remove anything you don't need.",
    memoryEmpty: "Nothing yet. Tell me what you don't eat, what you like or what you're working towards, and I'll remember.",
    kinds: { avoid: "Don't suggest", like: "Likes", goal: "Goals", habit: "Habits", note: "Other" } as Record<MemoryKind, string>,
    remove: "Remove",
    excluded: "Excluding foods with",
    access: "Diary access",
    accessHint: "The diary summary and memory are sent to the AI service with your question.",
    pages: { diary: "Diary", products: "Foods", statistics: "Statistics", vitamins: "Vitamins", settings: "Profile", other: "App" },
  },
};
type Texts = (typeof TEXT)["ru"];

/** Письмо о неделе обычным текстом сообщения. */
function letterMessage(letter: WeeklyLetter, L: Texts, locale: string, name: (slug: string) => string): Message {
  const T = L.letter;
  const dateLocale = locale === "ru" ? ru : enUS;
  const sameMonth = letter.from.getMonth() === letter.to.getMonth();
  const range =
    locale === "ru"
      ? `${format(letter.from, sameMonth ? "d" : "d MMMM", { locale: dateLocale })}–${format(letter.to, "d MMMM", { locale: dateLocale })}`
      : `${format(letter.from, "MMMM d", { locale: dateLocale })}–${format(letter.to, sameMonth ? "d" : "MMMM d", { locale: dateLocale })}`;
  const change = (c: { slug: string; was: number; now: number }) => `- ${name(c.slug)}: ${c.was}% → ${c.now}%`;
  const lines = [
    `**${T.title(range)}**`,
    T.facts(letter.loggedDays, letter.kcal.toLocaleString(locale)),
    ...(letter.better.length ? [`**${T.better}**`, ...letter.better.map(change)] : []),
    ...(letter.worse.length ? [`**${T.worse}**`, ...letter.worse.map(change)] : []),
    ...(letter.low.length
      ? [`**${T.low}**`, ...letter.low.map((l) => `- ${name(l.slug)}: ${l.percent}% ${T.ofNorm}`)]
      : [T.allGood]),
    ...(letter.goal
      ? [`**${T.goal}**`, T.goalText(name(letter.goal.slug), letter.goal.foods.join(", "))]
      : []),
  ];
  return {
    id: `letter-${letter.week}`,
    role: "assistant",
    text: lines.join("\n"),
    letter: letter.goal ? { suggest: T.suggest(midSentence(name(letter.goal.slug))) } : {},
  };
}

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const pageName = (pathname: string, L: Texts) => {
  if (pathname.startsWith("/food-diary")) return L.pages.diary;
  if (pathname.startsWith("/product")) return L.pages.products;
  if (pathname.startsWith("/statistics")) return L.pages.statistics;
  if (pathname.startsWith("/vitamin")) return L.pages.vitamins;
  if (pathname.startsWith("/settings")) return L.pages.settings;
  return L.pages.other;
};

const readStorage = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};
const writeStorage = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // переполнено или запрещено — переписка просто не сохранится
  }
};

// ---------- Разметка ответа: **жирный** и списки ----------
const inline = (text: string): ReactNode[] =>
  text.split(/\*\*(.+?)\*\*/g).map((part, i) =>
    i % 2 === 1 ? <strong key={i}>{part}</strong> : <Fragment key={i}>{part.replace(/\*\*/g, "")}</Fragment>
  );

function RichText({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let items: string[] = [];
  let ordered = false;
  const flush = () => {
    if (items.length === 0) return;
    const List = ordered ? "ol" : "ul";
    blocks.push(
      <List key={blocks.length}>
        {items.map((item, i) => (
          <li key={i}>{inline(item)}</li>
        ))}
      </List>
    );
    items = [];
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const bullet = line.match(/^[-•*]\s+(.*)$/);
    const number = line.match(/^\d+[.)]\s+(.*)$/);
    if (bullet || number) {
      if (ordered !== Boolean(number)) flush();
      ordered = Boolean(number);
      items.push((bullet ?? number)![1]);
      continue;
    }
    flush();
    if (!line) continue;
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    blocks.push(
      <p key={blocks.length}>{heading ? <strong>{heading[1].replace(/\*\*/g, "")}</strong> : inline(line)}</p>
    );
  }
  flush();
  return <>{blocks}</>;
}

// ---------- Карточка «что сделано» ----------
function ActionView({
  card,
  L,
  locale,
  canUndo,
  onUndo,
  onOpen,
}: {
  card: Card;
  L: Texts;
  locale: string;
  canUndo: boolean;
  onUndo: () => void;
  onOpen: (date: string) => void;
}) {
  const dateLocale = locale === "ru" ? ru : enUS;
  const days = new Map<string, NonNullable<Card["rows"]>>();
  for (const row of card.rows ?? []) {
    const key = row.date ?? "";
    days.set(key, [...(days.get(key) ?? []), row]);
  }
  return (
    <div
      className={`${styles["card"]} ${card.rows ? "" : styles["card--line"]} ${card.undone ? styles["card--undone"] : ""}`}
    >
      <div className={styles["card-main"]}>
        <p className={styles["card-title"]}>{L.card[card.kind](card.count)}</p>
        {card.text && <p className={styles["card-text"]}>{card.text}</p>}
      </div>
      {Array.from(days, ([date, rows]) => {
        const kcal = rows.reduce((sum, r) => sum + (r.kcal ?? 0), 0);
        const body = rows.map((r, i) => (
          <p key={i} className={styles["card-row"]}>
            <b>{L.meals[r.meal ?? ""] ?? ""}</b> {r.items.map((i) => `${i.name} ${i.grams} ${L.gram}`).join(", ")}
          </p>
        ));
        if (!date) return <Fragment key="one">{body}</Fragment>;
        return (
          <details key={date} className={styles["card-day"]} open={days.size === 1}>
            <summary>
              <span>{format(new Date(`${date}T00:00:00`), "EEEEEE, d MMMM", { locale: dateLocale })}</span>
              <span className={styles["card-kcal"]}>
                {kcal} {L.kcal}
              </span>
            </summary>
            {body}
          </details>
        );
      })}
      <div className={styles["card-actions"]}>
        {card.undone ? (
          <span className={styles["card-kcal"]}>{L.undone}</span>
        ) : (
          <>
            {canUndo && (
              <button type="button" className={styles["text-btn"]} onClick={onUndo}>
                {L.undo}
              </button>
            )}
            {card.date && (
              <button
                type="button"
                className={`${styles["text-btn"]} ${styles["text-btn--main"]}`}
                onClick={() => onOpen(card.date!)}
              >
                {L.open}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ---------- Память ----------
function MemoryView({
  L,
  consent,
  onConsent,
}: {
  L: Texts;
  consent: Consent;
  onConsent: (value: Exclude<Consent, null>) => void;
}) {
  const [items, setItems] = useState<MemoryItem[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadMemory().then((list) => !cancelled && setItems(list));
    return () => {
      cancelled = true;
    };
  }, []);
  const remove = async (id: string) => {
    await removeMemory(id);
    setItems(await loadMemory());
  };
  return (
    <div className={styles["list"]}>
      <label className={styles["access"]}>
        <span>
          <b>{L.access}</b>
          <small>{L.accessHint}</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={consent === "full"}
          onChange={(e) => onConsent(e.target.checked ? "full" : "none")}
        />
      </label>
      <p className={styles["note"]}>{items?.length ? L.memoryIntro : items ? L.memoryEmpty : ""}</p>
      {(Object.keys(L.kinds) as MemoryKind[]).map((kind) => {
        const group = (items ?? []).filter((m) => m.kind === kind);
        if (group.length === 0) return null;
        return (
          <section key={kind}>
            <h3 className={styles["memory-kind"]}>{L.kinds[kind]}</h3>
            {group.map((m) => (
              <div key={m.id} className={styles["memory-item"]}>
                <span>
                  {m.text}
                  {m.words && <small>{L.excluded}: {m.words.join(", ")}</small>}
                </span>
                <button
                  type="button"
                  className={styles["icon-btn"]}
                  onClick={() => void remove(m.id)}
                  aria-label={`${L.remove}: ${m.text}`}
                >
                  <CrossIcon />
                </button>
              </div>
            ))}
          </section>
        );
      })}
    </div>
  );
}

const CrossIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  </svg>
);

// ---------- Шторка ----------
export default function ChatSheet({
  open,
  pathname,
  question,
  onQuestionTaken,
  onClose,
  onReplyWhileClosed,
}: {
  open: boolean;
  pathname: string;
  /** Вопрос из подсказки над кнопкой: отправляется сам */
  question: string | null;
  onQuestionTaken: () => void;
  onClose: () => void;
  onReplyWhileClosed: () => void;
}) {
  const locale = useLocale();
  const L = TEXT[locale === "ru" ? "ru" : "en"];
  const { navigate } = usePageTransition();
  const nutrientName = useNutrientName();

  const [messages, setMessages] = useState<Message[]>(() => readStorage<Message[]>(STORAGE_KEY, []));
  const [consent, setConsentState] = useState<Consent>(() => readStorage<Consent>(CONSENT_KEY, null));
  const [view, setView] = useState<"chat" | "memory">("chat");
  const [expanded, setExpanded] = useState(false);
  const [input, setInput] = useState("");
  const [status, setStatus] = useState<string | null>(null); // не null — помощник занят
  const [error, setError] = useState<string | null>(null);
  const [greeting, setGreeting] = useState<{ name: string; hint: LocalHint | null }>({ name: "", hint: null });

  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Диктовка: текст появляется в поле, отправляет его человек сам
  const [canDictate, setCanDictate] = useState(false);
  const [dictation, setDictation] = useState<"off" | "on" | "failed">("off");
  const mic = useRef<Listening | null>(null);
  useEffect(() => {
    if (!open) return;
    void isSpeechAvailable().then(setCanDictate);
    return () => {
      mic.current?.cancel();
      mic.current = null;
      setDictation("off");
    };
  }, [open]);
  const dictate = () => {
    setDictation("on");
    const session = listen(locale, (heard) => mic.current === session && setInput(heard.slice(0, MAX_INPUT)));
    mic.current = session;
    session.result
      .then(([best]) => {
        if (mic.current !== session) return;
        if (best) setInput(best.slice(0, MAX_INPUT));
        setDictation("off");
      })
      .catch(() => mic.current === session && setDictation("failed"));
  };
  const dragStart = useRef<number | null>(null);
  const [dragY, setDragY] = useState(0);
  const undos = useRef(new Map<string, () => Promise<void>>()); // живут, пока открыто приложение
  const [undoKeys, setUndoKeys] = useState<Set<string>>(() => new Set());
  const abort = useRef<AbortController | null>(null);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => writeStorage(STORAGE_KEY, messages.slice(-MAX_STORED)), [messages]);

  const setConsent = (value: Exclude<Consent, null>) => {
    setConsentState(value);
    writeStorage(CONSENT_KEY, value);
    void track(AnalyticsEvent.AssistantConsent, { value });
  };

  const close = useCallback(() => {
    setExpanded(false);
    setDragY(0);
    setView("chat");
    onClose();
  }, [onClose]);
  useBackHandler(() => {
    if (view === "memory") setView("chat");
    else close();
    return true;
  }, open);

  // Приветствие по данным дневника — считается на телефоне, без ИИ
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    loadInsight(locale)
      .then((insight) => {
        if (!cancelled) setGreeting({ name: insight.profile?.name?.trim() ?? "", hint: localHint(insight) });
      })
      .catch((e) => console.error("[assistant] greeting:", e));
    return () => {
      cancelled = true;
    };
  }, [open, locale]);

  // Раз в неделю — письмо о прошедшей неделе. Считается на телефоне и модели
  // передаётся, только если человек разрешил доступ к дневнику (см. run).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const deliver = async () => {
      if (isLetterRead()) return;
      const letter = await buildWeeklyLetter(locale);
      if (cancelled || !letter) return;
      const message = letterMessage(letter, L, locale, (slug) => nutrientName({ id: slug, slug, name: slug }));
      markLetterRead(letter.week);
      setMessages((list) => (list.some((m) => m.id === message.id) ? list : [...list, message]));
    };
    deliver().catch((e) => console.error("[assistant] letter:", e));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- раз за открытие чата
  }, [open, locale]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, status, error, open, view]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [input, open, view]);

  const run = async (history: Message[]) => {
    const ctrl = new AbortController();
    abort.current = ctrl;
    setError(null);
    setStatus("thinking");
    try {
      const reply = await askAssistant({
        history: consent === "full" ? history : history.filter((m) => !m.letter),
        locale,
        page: pageName(pathname, L),
        withDiary: consent === "full",
        onStatus: setStatus,
        signal: ctrl.signal,
      });
      const id = newId();
      reply.cards.forEach((card, i) => card.undo && undos.current.set(`${id}:${i}`, card.undo));
      setUndoKeys(new Set(undos.current.keys()));
      const text = reply.text || (reply.cards.length ? L.doneWithoutText : "");
      if (!text) throw new ChatError("empty_reply");
      setMessages((m) => [
        ...m,
        {
          id,
          role: "assistant",
          text,
          ...(reply.cards.length
            ? { cards: reply.cards.map((card) => ({ ...card, undo: undefined })), actions: reply.actions }
            : {}),
        },
      ]);
      reply.cards.forEach((card) => void track(AnalyticsEvent.AssistantAction, { kind: card.kind, count: card.count }));
      if (!openRef.current) onReplyWhileClosed();
    } catch (e) {
      const code = e instanceof ChatError ? e.code : "other";
      if (code !== "aborted") {
        console.error("[assistant]", code, e);
        setError(L.errors[code] ?? L.errors.other);
      }
    } finally {
      setStatus(null);
      abort.current = null;
    }
  };

  const send = (raw: string) => {
    const text = raw.trim().slice(0, MAX_INPUT);
    if (!text || status !== null || consent === null) return;
    const history = [...messages, { id: newId(), role: "user" as const, text }];
    setMessages(history);
    setInput("");
    void track(AnalyticsEvent.AssistantMessage);
    void run(history);
  };

  // Вопрос из подсказки над кнопкой. Нет согласия — подставляем в поле, решает человек.
  useEffect(() => {
    if (!open || !question) return;
    const timer = setTimeout(() => {
      onQuestionTaken();
      if (consent === null || status !== null) setInput(question);
      else send(question);
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- один раз на вопрос
  }, [open, question]);

  const undo = async (messageId: string, index: number) => {
    const key = `${messageId}:${index}`;
    const action = undos.current.get(key);
    if (!action) return;
    undos.current.delete(key);
    setUndoKeys(new Set(undos.current.keys()));
    try {
      await action();
      setMessages((list) =>
        list.map((m) =>
          m.id === messageId
            ? {
                ...m,
                cards: m.cards?.map((c, i) => (i === index ? { ...c, undone: true } : c)),
                // модель должна знать, что этого в дневнике больше нет
                actions: m.actions?.map((a, i) => (i === index ? `${a} (the user undid this)` : a)),
              }
            : m
        )
      );
    } catch (e) {
      console.error("[assistant] undo:", e);
      setError(L.errors.other);
    }
  };

  const openDay = (date: string) => {
    openDiaryDate(date);
    if (!pathname.startsWith("/food-diary")) navigate("/food-diary", "right");
    close();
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

  const hintText = useMemo(() => {
    const { hint } = greeting;
    const name = (slug: string) => midSentence(nutrientName({ id: slug, slug, name: slug }));
    if (consent === "none") return L.noData;
    if (!hint) return "";
    if (hint.kind === "empty") return L.hints.empty();
    if (hint.kind === "nothingToday") return L.hints.nothingToday(hint.low ? name(hint.low) : null);
    if (hint.kind === "over") return L.hints.over(name(hint.slug));
    if (hint.kind === "low") return L.hints.low(name(hint.slug), hint.percent);
    return L.hints.good();
  }, [greeting, L, nutrientName, consent]);

  const chips = useMemo(() => {
    const c = L.chips;
    const kind = greeting.hint?.kind;
    if (consent === "none") return [c.dinner, c.fiber];
    if (kind === "empty") return [c.log, c.planTomorrow];
    if (kind === "nothingToday") return [c.log, c.planTomorrow, c.week, c.month];
    return [c.missing, new Date().getHours() >= 15 ? c.dinner : c.planTomorrow, c.planWeek, c.week, c.month];
  }, [greeting, L, consent]);

  if (!open) return null;
  const busy = status !== null;
  const ready = isChatConfigured && consent !== null;

  return (
    <BodyPortal>
      <div className={styles["overlay"]} onClick={close}>
        <div
          className={`${styles["sheet"]} ${expanded || messages.length > 0 || (isChatConfigured && consent === null) ? styles["sheet--expanded"] : ""}`}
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
            aria-label={expanded ? L.collapse : L.expand}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setExpanded((v) => !v)}
          >
            <span className={styles["handle"]} />
          </div>

          <header className={styles["header"]}>
            <h2 id="chat-title" className={styles["title"]}>
              {view === "memory" ? L.memory : L.title}
            </h2>
            {view === "chat" && messages.length > 0 && !busy && (
              <button type="button" className={styles["text-btn"]} onClick={() => setMessages([])}>
                {L.clear}
              </button>
            )}
            <button
              type="button"
              className={styles["text-btn"]}
              onClick={() => setView((v) => (v === "chat" ? "memory" : "chat"))}
            >
              {view === "chat" ? L.memory : L.back}
            </button>
            <button type="button" className={styles["icon-btn"]} onClick={close} aria-label={L.close}>
              <CrossIcon />
            </button>
          </header>

          {view === "memory" ? (
            <MemoryView L={L} consent={consent} onConsent={setConsent} />
          ) : (
            <>
              <div className={styles["list"]} ref={listRef} aria-live="polite">
                <div className={`${styles["msg"]} ${styles["msg--assistant"]}`}>
                  {L.hello(greeting.name)}
                  {hintText}
                </div>
                <p className={styles["note"]}>{L.disclaimer}</p>
                {!isChatConfigured && <p className={styles["error"]}>{L.notConfigured}</p>}

                {isChatConfigured && consent === null && (
                  <section className={styles["card"]}>
                    <p className={styles["card-title"]}>{L.consentTitle}</p>
                    {L.consent.map((text) => (
                      <p key={text} className={styles["card-text"]}>
                        {text}
                      </p>
                    ))}
                    <div className={styles["consent-actions"]}>
                      <button type="button" className={styles["primary-btn"]} onClick={() => setConsent("full")}>
                        {L.allow}
                      </button>
                      <button type="button" className={styles["text-btn"]} onClick={() => setConsent("none")}>
                        {L.deny}
                      </button>
                    </div>
                  </section>
                )}

                {messages.map((m) => (
                  <Fragment key={m.id}>
                    <div className={`${styles["msg"]} ${styles[`msg--${m.role}`]}`}>
                      {m.role === "assistant" ? <RichText text={m.text} /> : m.text}
                    </div>
                    {m.cards?.map((card, i) => (
                      <ActionView
                        key={i}
                        card={card}
                        L={L}
                        locale={locale}
                        canUndo={undoKeys.has(`${m.id}:${i}`)}
                        onUndo={() => void undo(m.id, i)}
                        onOpen={openDay}
                      />
                    ))}
                    {m.letter?.suggest && ready && !busy && m === messages[messages.length - 1] && (
                      <div className={styles["chips"]}>
                        <button type="button" className={styles["chip"]} onClick={() => send(m.letter!.suggest!)}>
                          {m.letter.suggest}
                        </button>
                      </div>
                    )}
                  </Fragment>
                ))}

                {busy && (
                  <div className={`${styles["msg"]} ${styles["msg--assistant"]} ${styles["typing"]}`}>
                    <i />
                    <i />
                    <i />
                    <span>{L.status[status] ?? L.status.thinking}</span>
                  </div>
                )}
                {error && (
                  <div className={styles["error-row"]} role="alert">
                    <p className={styles["error"]}>{error}</p>
                    {messages[messages.length - 1]?.role === "user" && (
                      <button type="button" className={styles["text-btn"]} onClick={() => void run(messages)}>
                        {L.retry}
                      </button>
                    )}
                  </div>
                )}

                {ready && messages.length === 0 && !busy && (
                  <div className={styles["chips"]}>
                    {chips.map((s) => (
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
                  send(input);
                }}
              >
                <textarea
                  ref={inputRef}
                  className={styles["input"]}
                  value={input}
                  rows={1}
                  maxLength={MAX_INPUT}
                  placeholder={dictation === "on" ? L.listening : dictation === "failed" ? L.notHeard : L.placeholder}
                  aria-label={L.placeholder}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      send(input);
                    }
                  }}
                />
                {busy ? (
                  <button type="button" className={styles["send"]} onClick={() => abort.current?.abort()} aria-label={L.stop}>
                    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                      <rect x="3" y="3" width="10" height="10" rx="2" fill="currentColor" />
                    </svg>
                  </button>
                ) : dictation === "on" || (canDictate && !input.trim()) ? (
                  <button
                    type="button"
                    className={styles["send"]}
                    aria-label={dictation === "on" ? L.stop : L.dictate}
                    onClick={() => (dictation === "on" ? mic.current?.stop() : dictate())}
                  >
                    {dictation === "on" ? (
                      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                        <rect x="3" y="3" width="10" height="10" rx="2" fill="currentColor" />
                      </svg>
                    ) : (
                      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                        <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
                        <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                      </svg>
                    )}
                  </button>
                ) : (
                  <button type="submit" className={styles["send"]} disabled={!input.trim() || !ready} aria-label={L.send}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <path d="M4 12l16-8-6 16-2.5-6.5L4 12z" fill="currentColor" />
                    </svg>
                  </button>
                )}
              </form>
            </>
          )}
        </div>
      </div>
    </BodyPortal>
  );
}
