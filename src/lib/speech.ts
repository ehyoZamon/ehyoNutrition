// lib/speech.ts
// Микрофон: речь -> текст. Распознаёт служба телефона (обычно Google), звук
// приложение не хранит и никуда само не отправляет. В браузере (npm run dev) то
// же самое делает webkitSpeechRecognition.

import { Capacitor } from "@capacitor/core";
import { SpeechRecognition } from "@capacitor-community/speech-recognition";

export type SpeechProblem = "denied" | "unavailable" | "silence" | "offline";

export class SpeechError extends Error {
  constructor(public problem: SpeechProblem) {
    super(`[speech] ${problem}`);
  }
}

export type Listening = {
  /** Человек договорил: распознать то, что уже сказано */
  stop: () => void;
  /** Закрыть микрофон, результат не нужен */
  cancel: () => void;
  /** Варианты распознавания, лучший — первый */
  result: Promise<string[]>;
};

const POLL_MS = 300;
const FINAL_WAIT_MS = 3000; // последний вариант приходит уже после конца речи
const SETTLE_MS = 500;
const MAX_MS = 60_000;

const language = (locale: string) => (locale === "ru" ? "ru-RU" : "en-US");
const silence = () => new SpeechError(navigator.onLine === false ? "offline" : "silence");

// --- браузер ---------------------------------------------------------------
type WebRecognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};
const webRecognition = () =>
  (window as unknown as { webkitSpeechRecognition?: new () => WebRecognition }).webkitSpeechRecognition;

let availability: Promise<boolean> | null = null;

/** Есть ли на этом телефоне распознавание речи. Нет — кнопку микрофона не показываем. */
export function isSpeechAvailable(): Promise<boolean> {
  availability ??= (async () => {
    if (!Capacitor.isNativePlatform()) return Boolean(webRecognition());
    if (!Capacitor.isPluginAvailable("SpeechRecognition")) return false;
    return (await SpeechRecognition.available()).available;
  })().catch(() => false);
  return availability;
}

/** Включает микрофон. onText получает текст по мере речи. */
export function listen(locale: string, onText: (text: string) => void): Listening {
  return Capacitor.isNativePlatform() ? listenNative(locale, onText) : listenWeb(locale, onText);
}

function listenNative(locale: string, onText: (text: string) => void): Listening {
  let cancelled = false;
  let started = false;
  // stop() плагина на Android не отвечает при успехе — ждать его нельзя
  const close = () => void SpeechRecognition.stop().catch(() => {});

  const result = (async () => {
    let state = (await SpeechRecognition.checkPermissions()).speechRecognition;
    if (state !== "granted") state = (await SpeechRecognition.requestPermissions()).speechRecognition;
    if (state !== "granted") throw new SpeechError("denied");
    if (cancelled) return [];

    let matches: string[] = [];
    let heardAt = 0;
    await SpeechRecognition.removeAllListeners();
    await SpeechRecognition.addListener("partialResults", (data) => {
      const list = (data.matches ?? []).filter((m) => m.trim());
      if (cancelled || list.length === 0) return;
      matches = list;
      heardAt = Date.now();
      onText(list[0]);
    });
    try {
      await SpeechRecognition.start({ language: language(locale), maxResults: 5, partialResults: true, popup: false });
      started = true;
      if (cancelled) close();

      // Об ошибке после старта плагин не сообщает, он только перестаёт слушать —
      // поэтому спрашиваем состояние сами
      const from = Date.now();
      while (!cancelled && (await SpeechRecognition.isListening()).listening) {
        if (Date.now() - from > MAX_MS) close();
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
      const ended = Date.now();
      while (!cancelled && Date.now() - ended < FINAL_WAIT_MS) {
        if (heardAt > ended && Date.now() - heardAt > SETTLE_MS) break;
        await new Promise((r) => setTimeout(r, 100));
      }
    } finally {
      await SpeechRecognition.removeAllListeners();
    }
    if (!cancelled && matches.length === 0) throw silence();
    return cancelled ? [] : matches;
  })();

  return {
    stop: () => {
      if (started) close();
    },
    cancel: () => {
      cancelled = true;
      if (started) close();
    },
    result,
  };
}

function listenWeb(locale: string, onText: (text: string) => void): Listening {
  const Recognition = webRecognition();
  if (!Recognition) return { stop() {}, cancel() {}, result: Promise.reject(new SpeechError("unavailable")) };
  const rec = new Recognition();
  rec.lang = language(locale);
  rec.continuous = false;
  rec.interimResults = true;
  rec.maxAlternatives = 5;
  let matches: string[] = [];
  let cancelled = false;
  const result = new Promise<string[]>((resolve, reject) => {
    rec.onresult = (e) => {
      const parts = Array.from(e.results);
      const whole = parts.map((p) => p[0].transcript).join(" ").trim();
      matches = parts.length === 1 ? Array.from(parts[0], (a) => a.transcript) : [whole];
      if (!cancelled) onText(whole);
    };
    rec.onerror = (e) => {
      if (cancelled) resolve([]);
      else if (e.error === "not-allowed" || e.error === "service-not-allowed") reject(new SpeechError("denied"));
      else reject(e.error === "network" ? new SpeechError("offline") : silence());
    };
    rec.onend = () => (matches.length || cancelled ? resolve(matches) : reject(silence()));
  });
  rec.start();
  return {
    stop: () => rec.stop(),
    cancel: () => {
      cancelled = true;
      rec.abort();
    },
    result,
  };
}
