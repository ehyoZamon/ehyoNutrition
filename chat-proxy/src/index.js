// chat-proxy/src/index.js — прокси между приложением NutriDiary и ИИ (Cloudflare Worker).
// Провайдер задаётся переменной PROVIDER в wrangler.toml: "groq" (по умолчанию) или "anthropic".
//
// Зачем: ключ API нельзя класть в приложение (его достанут из APK). Ключ хранится
// здесь как секрет, прокси добавляет системные инструкции и ограничивает запросы.
//
// Приложение шлёт:  POST /chat  { history: [{role, text}], context: {page, path}, locale }
// Прокси отвечает:   { text: "..." }  или  { error: "..." } с кодом 4xx/5xx
//
// Секрет:  npx wrangler secret put GROQ_API_KEY       (для Groq)
//          npx wrangler secret put ANTHROPIC_API_KEY  (для Claude)
// Деплой:  npx wrangler deploy

const PROVIDERS = {
  // Groq: формат OpenAI Chat Completions, бесплатный тариф с лимитами на аккаунт
  groq: {
    url: "https://api.groq.com/openai/v1/chat/completions",
    model: "openai/gpt-oss-120b",
    maxTokens: 1500, // у gpt-oss часть токенов уходит на скрытые рассуждения
  },
  // Claude API
  anthropic: {
    url: "https://api.anthropic.com/v1/messages",
    version: "2023-06-01",
    model: "claude-haiku-5-5",
    maxTokens: 800,
  },
};
const MAX_HISTORY = 20; // сколько последних сообщений отправлять модели
const MAX_MESSAGE_CHARS = 1000;
const RATE_LIMIT = { requests: 20, windowMs: 10 * 60 * 1000 }; // 20 сообщений за 10 минут с одного адреса

// Откуда разрешены запросы: Capacitor на Android (androidScheme https) и локальная разработка
const ALLOWED_ORIGINS = new Set(["https://localhost", "http://localhost", "capacitor://localhost", "http://localhost:3000"]);

const SYSTEM_PROMPT = {
  ru: `Ты — помощник по питанию в приложении-дневнике NutriDiary. Отвечай по-русски, коротко и по делу: 2–6 предложений или короткий список.

Что ты делаешь: помогаешь вести дневник питания, объясняешь пользу продуктов и нутриентов, предлагаешь сбалансированные варианты блюд и рационов, советуешь по воде, сну и активности в рамках здорового образа жизни. Можно просто поболтать на отвлечённые темы.

Границы:
- Ты не врач. Не ставь диагнозы, не назначай лекарства, добавки в дозировках и лечебные диеты.
- При беременности, кормлении грудью, диабете, болезнях почек, печени, сердца, аллергиях и у детей советуй обсудить питание с врачом.
- Не предлагай рационы ниже 1200 ккал для взрослых и голодание.
- Если пользователь пишет о страхе еды, вызывании рвоты, сильном ограничении или ненависти к телу — отвечай бережно, без цифр калорий и без советов по похудению, и предложи обратиться к специалисту.
- Цифры калорий и нутриентов из дневника пользователя ты пока не видишь: не выдумывай их, а подсказывай, где посмотреть в приложении (Дневник, Статистика).`,
  en: `You are the nutrition assistant in the NutriDiary food diary app. Reply in English, short and to the point: 2–6 sentences or a short list.

You help keep a food diary, explain what foods and nutrients do, suggest balanced meals and day plans, and give healthy-lifestyle tips on water, sleep and activity. Casual small talk is fine.

Limits:
- You are not a doctor. Do not diagnose, prescribe medicines, dosed supplements or therapeutic diets.
- For pregnancy, breastfeeding, diabetes, kidney, liver or heart disease, allergies and children, suggest discussing nutrition with a doctor.
- Never suggest plans below 1200 kcal for adults, or fasting.
- If the user mentions fear of food, purging, severe restriction or hating their body, reply gently, with no calorie numbers or weight-loss tips, and suggest talking to a professional.
- You cannot see the user's diary numbers yet: do not invent them; point to where to find them in the app (Diary, Statistics).`,
};

const hits = new Map(); // простой лимит в памяти воркера (сбрасывается при перезапуске)

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : "https://localhost",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

const json = (body, status, origin) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...corsHeaders(origin) },
  });

function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) ?? []).filter((t) => now - t < RATE_LIMIT.windowMs);
  if (list.length >= RATE_LIMIT.requests) return true;
  list.push(now);
  hits.set(ip, list);
  return false;
}

class UpstreamError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function postJson(url, headers, body) {
  let res;
  try {
    res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  } catch (e) {
    throw new UpstreamError(0, `unreachable: ${e.message}`);
  }
  if (!res.ok) throw new UpstreamError(res.status, (await res.text()).slice(0, 500));
  return res.json();
}

async function askGroq(env, system, messages) {
  const p = PROVIDERS.groq;
  const model = env.GROQ_MODEL || p.model;
  const body = {
    model,
    messages: [{ role: "system", content: system }, ...messages],
    max_completion_tokens: p.maxTokens,
    temperature: 0.6,
  };
  // gpt-oss рассуждает перед ответом; low — быстрее и экономнее для чата
  if (model.startsWith("openai/gpt-oss")) body.reasoning_effort = "low";
  const data = await postJson(p.url, { Authorization: `Bearer ${env.GROQ_API_KEY}` }, body);
  return (data.choices?.[0]?.message?.content ?? "").trim();
}

async function askClaude(env, system, messages) {
  const p = PROVIDERS.anthropic;
  const data = await postJson(
    p.url,
    { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": p.version },
    { model: env.ANTHROPIC_MODEL || p.model, max_tokens: p.maxTokens, system, messages },
  );
  return (data.content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n")
    .trim();
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("origin") ?? "";
    const url = new URL(request.url);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
    if (request.method !== "POST" || url.pathname !== "/chat") return json({ error: "not_found" }, 404, origin);
    if (!ALLOWED_ORIGINS.has(origin)) return json({ error: "forbidden" }, 403, origin);

    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
    if (rateLimited(ip)) return json({ error: "rate_limited" }, 429, origin);

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "bad_json" }, 400, origin);
    }

    // Проверяем и обрезаем вход: только роли user/assistant, только текст, ограниченная длина
    const locale = body?.locale === "ru" ? "ru" : "en";
    const history = Array.isArray(body?.history) ? body.history : [];
    const messages = history
      .filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.text === "string" && m.text.trim())
      .slice(-MAX_HISTORY)
      .map((m) => ({ role: m.role, content: m.text.slice(0, MAX_MESSAGE_CHARS) }));
    while (messages.length && messages[0].role !== "user") messages.shift(); // диалог должен начинаться с user
    if (!messages.length || messages[messages.length - 1].role !== "user") return json({ error: "bad_history" }, 400, origin);

    const page = typeof body?.context?.page === "string" ? body.context.page.slice(0, 40) : "";
    const system = SYSTEM_PROMPT[locale] + (page ? `\n\n${locale === "ru" ? "Пользователь сейчас на экране" : "The user is now on the screen"}: ${page}.` : "");

    const provider = env.PROVIDER === "anthropic" ? "anthropic" : "groq";
    let text;
    try {
      text = provider === "anthropic" ? await askClaude(env, system, messages) : await askGroq(env, system, messages);
    } catch (e) {
      console.log(`${provider} error`, e.status ?? "", e.message);
      return json({ error: e.status === 429 ? "busy" : "upstream_error" }, 502, origin);
    }
    if (!text) return json({ error: "empty_reply" }, 502, origin);
    return json({ text }, 200, origin);
  },
};
