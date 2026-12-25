// lib/assistant/agent.ts
// Разговор с помощником: собрать данные → спросить модель → выполнить то, о чём
// она просит → вернуть результат → … → ответ. Модель и поставщик здесь не
// упоминаются: ими занимается прокси (chat-proxy), менять приложение не нужно.

import { buildSnapshot, loadInsight, type Insight } from "./diaryInsight";
import { loadMemory } from "./memory";
import { TOOL_SPECS, planFoods, runTool, type ActionCard } from "./tools";

const CHAT_URL = process.env.NEXT_PUBLIC_CHAT_URL ?? "";
const TIMEOUT_MS = 60_000;
/** Сколько раз подряд модель может просить инструменты в одном ответе. */
const MAX_STEPS = 6;
const HISTORY_MESSAGES = 12;
const HISTORY_CHARS = 6_000;
/** Сколько готовы сами подождать, если у модели кончился минутный лимит. */
const MAX_WAIT_S = 30;

export const isChatConfigured = CHAT_URL !== "";

type Call = { id: string; name: string; args: Record<string, unknown> };
type WireMessage =
  | { role: "user"; text: string }
  | { role: "assistant"; text: string; calls?: Call[] }
  | { role: "tool"; id: string; name: string; text: string };

export type ChatTurn = { role: "user" | "assistant"; text: string; actions?: string[] };

export class ChatError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

/** Идёт на экран, пока помощник думает: имя инструмента, "thinking" или "waiting". */
export type StatusHandler = (status: string) => void;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new ChatError("aborted"));
    }, { once: true });
  });

async function post(body: unknown, signal: AbortSignal | undefined, onStatus: StatusHandler) {
  for (let attempt = 0; ; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    const abort = () => ctrl.abort();
    signal?.addEventListener("abort", abort, { once: true });
    let res: Response;
    let data: { text?: string; calls?: Call[]; error?: string; retryAfter?: number };
    try {
      res = await fetch(CHAT_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      data = await res.json().catch(() => ({}));
    } catch {
      throw new ChatError(signal?.aborted ? "aborted" : ctrl.signal.aborted ? "timeout" : "network");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
    if (res.ok && (typeof data.text === "string" || data.calls?.length)) {
      return { text: data.text ?? "", calls: data.calls ?? [] };
    }
    const wait = data.retryAfter ?? 8;
    if (data.error === "busy" && attempt < 2 && wait <= MAX_WAIT_S) {
      onStatus("waiting");
      await sleep((wait + 1) * 1000, signal);
      continue;
    }
    // Ждать больше пары минут — значит, кончился дневной лимит, а не минутный
    if (data.error === "busy" && wait > 120) throw new ChatError("day_limit");
    throw new ChatError(data.error ?? `http_${res.status}`);
  }
}

/** Недавняя переписка в пределах бюджета; о сделанном напоминаем модели строкой. */
function recentHistory(turns: ChatTurn[]): WireMessage[] {
  const out: WireMessage[] = [];
  let chars = 0;
  for (const turn of turns.slice(-HISTORY_MESSAGES).reverse()) {
    const done = turn.actions?.length ? `\n[done: ${turn.actions.join("; ")}]` : "";
    const text = turn.text + done;
    chars += text.length;
    if (out.length > 0 && chars > HISTORY_CHARS) break;
    out.push({ role: turn.role, text });
  }
  return out.reverse();
}

const WANTS_PLAN =
  /рацион|меню|план|что (мне |бы )?(такого )?(съесть|поесть|приготов)|на (завтрак|обед|ужин|перекус)|meal|menu|plan|what.{0,20}(eat|cook)|for (breakfast|lunch|dinner)/i;

const WANTS_REVIEW = /оцени|разбер|анализ|проанализ|review|analy[sz]e|assess/i;

export type AgentReply = { text: string; cards: ActionCard[]; actions: string[] };

export async function askAssistant(options: {
  history: ChatTurn[]; // последним — вопрос пользователя
  locale: string;
  page: string;
  /** false — человек не разрешил передавать данные дневника: просто разговор */
  withDiary: boolean;
  onStatus: StatusHandler;
  signal?: AbortSignal;
}): Promise<AgentReply> {
  const { history, locale, page, withDiary, onStatus, signal } = options;
  const messages = recentHistory(history);
  const base = { v: 2, locale };

  if (!withDiary) {
    const context = "The user has not allowed access to the diary: no data and no tools. If they ask about their diary, tell them access can be turned on in Memory at the top of the chat.";
    const reply = await post({ ...base, context, messages, tools: [] }, signal, onStatus);
    return { text: reply.text, cards: [], actions: [] };
  }

  let insight: Insight = await loadInsight(locale);
  const buildContext = async () => buildSnapshot(insight, await loadMemory(), page);
  let context = await buildContext();
  // Просят план — сразу прикладываем продукты: на один запрос к модели меньше
  const question = history[history.length - 1]?.text ?? "";
  let foods = WANTS_PLAN.test(question) && !WANTS_REVIEW.test(question)
    ? `\n${locale === "ru" ? "ПРОДУКТЫ ДЛЯ ПЛАНА" : "FOODS FOR A PLAN"}: ${await planFoods({ locale, profile: insight.profile, insight })}`
    : "";

  const cards: ActionCard[] = [];
  const actions: string[] = [];
  for (let step = 0; ; step++) {
    const last = step === MAX_STEPS; // дальше только отвечать, без новых действий
    let reply: { text: string; calls: Call[] };
    try {
      reply = await post({ ...base, context: context + foods, messages, tools: last ? [] : TOOL_SPECS }, signal, onStatus);
    } catch (e) {
      // План уже записан, а связь оборвалась на последнем слове: действия показываем
      if (cards.length > 0 && !(e instanceof ChatError && e.code === "aborted")) return { text: "", cards, actions };
      throw e;
    }
    if (reply.calls.length === 0 || last) return { text: reply.text, cards, actions };

    messages.push({ role: "assistant", text: reply.text, calls: reply.calls });
    for (const call of reply.calls) {
      if (signal?.aborted) throw new ChatError("aborted");
      onStatus(call.name);
      const result = await runTool(call.name, call.args ?? {}, { locale, profile: insight.profile, insight });
      messages.push({ role: "tool", id: call.id, name: call.name, text: result.text });
      if (result.card) {
        cards.push(result.card);
        actions.push(`${call.name}: ${result.text.split("\n")[0]}`);
      }
    }
    onStatus("thinking");
    if (cards.some((card) => card.kind === "plan")) foods = ""; // план записан, список больше не нужен
    if (cards.length > 0) {
      insight = await loadInsight(locale); // дневник изменился — данные должны быть свежими
      context = await buildContext();
    }
  }
}
