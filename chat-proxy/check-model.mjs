// chat-proxy/check-model.mjs
// Проверка после смены модели или платформы: умеет ли она то, что нужно
// помощнику. Запуск (нужен Node 18+), адрес — тот же, что в NEXT_PUBLIC_CHAT_URL:
//
//   node check-model.mjs https://<ваш-адрес>.workers.dev/chat
//
// Ключи не нужны, дневник пользователя не используется: данные придуманные.

const url = process.argv[2];
if (!url) {
  console.log("Укажите адрес: node check-model.mjs https://<ваш-адрес>.workers.dev/chat");
  process.exit(1);
}

const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const FOODS = `id name: per 100 g
12 Овёс: 389kcal P17 F7 C66 fib11 (usual: 60g, breakfast)
31 Яйца: 143kcal P13 F10 C1 fib0 (usual: 110g, breakfast)
40 Курица: 165kcal P31 F4 C0 fib0 (usual: 150g, lunch)
45 Гречка: 343kcal P13 F3 C72 fib10
52 Чечевица: 116kcal P9 F0 C20 fib8 (rich in fiber)
60 Брокколи: 34kcal P3 F0 C7 fib3 (rich in vitamin-c)
71 Киви: 61kcal P1 F1 C15 fib3 (rich in vitamin-c)
80 Творог: 121kcal P17 F5 C3 fib0
90 Лосось: 208kcal P20 F13 C0 fib0
95 Оливковое масло: 884kcal P0 F100 C0 fib0`;
const CONTEXT = `NOW: ${day(0)}; screen: Дневник
USER: female, 30 years, 62 kg, 168 cm. Rough daily energy need ~1800 kcal at low activity (an estimate, not a target).
MEMORY: empty
WATER TODAY: 500 of 1900 ml
TODAY EATEN: breakfast: Овёс 60g 233kcal #1
total: 233 kcal, protein 10g, fat 4g, carbs 40g, fiber 7g
LAST 7 DAYS (without today): logged 6 of 7 days; average per logged day: 1640 kcal, protein 71g, fat 80g, carbs 150g, fiber 11g
average % of norm, low: vitamin-c 34%, fiber 44%
enough: protein, iron, calcium
most calories from: Сыр 37%, Белый хлеб 22%
DAYS THAT ALREADY HAVE A PLAN: none`;

const str = { type: "string" };
const foods = { type: "array", items: str, description: 'Foods as "id:grams", e.g. ["12:80"]' };
const obj = (properties, required) => ({ type: "object", properties, required });
const TOOLS = [
  {
    name: "save_plan",
    description: "Write planned meals into the diary.",
    parameters: obj(
      { days: { type: "array", items: obj({ date: str, breakfast: foods, lunch: foods, dinner: foods, snacks: foods }, ["date"]) } },
      ["days"],
    ),
  },
  {
    name: "remember",
    description: "Remember a lasting fact about the user. For avoid, words is required: stems of food names in Russian and English.",
    parameters: obj(
      { kind: { type: "string", enum: ["avoid", "like", "goal", "habit", "note"] }, text: str, words: { type: "array", items: str } },
      ["kind", "text"],
    ),
  },
  { name: "log_water", description: "Add drunk water for today, in ml.", parameters: obj({ ml: { type: "integer" } }, ["ml"]) },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ask(messages, context = CONTEXT) {
  for (let attempt = 0; ; attempt++) {
    const started = Date.now();
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://localhost" },
      body: JSON.stringify({ v: 2, locale: "ru", context, messages, tools: TOOLS }),
    });
    const data = await res.json().catch(() => ({}));
    if (data.error === "busy" && attempt < 3) {
      const wait = Math.min(60, (data.retryAfter ?? 15) + 1);
      console.log(`  …лимит, ждём ${Math.round(wait)} с`);
      await sleep(wait * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`${res.status} ${data.error ?? ""}`);
    return { text: "", calls: [], ...data, seconds: ((Date.now() - started) / 1000).toFixed(1) };
  }
}
const user = (text) => ({ role: "user", text });
const found = (reply, name) => reply.calls.find((c) => c.name === name)?.args;

const CHECKS = [
  ["Отвечает по данным дневника, а не «посмотрите в разделе»", async () => {
    const r = await ask([user("Чего мне не хватает на этой неделе и из-за чего?")]);
    return [/витамин\S* [cс]|клетчат/i.test(r.text) && !/(посмотр|открой|загляни)\S* .{0,25}(раздел|статистик)/i.test(r.text), r];
  }],
  ["Записывает план сама, без лишних вопросов", async () => {
    const r = await ask([user("Составь рацион на завтра")], `${CONTEXT}\nПРОДУКТЫ ДЛЯ ПЛАНА: ${FOODS}`);
    const plan = found(r, "save_plan")?.days?.[0];
    const items = plan ? ["breakfast", "lunch", "dinner", "snacks"].flatMap((m) => plan[m] ?? []) : [];
    return [plan?.date === day(1) && items.length >= 5 && items.every((i) => /^\d+:\d+$/.test(i)), r];
  }],
  ["Рассказывает о плане после записи", async () => {
    const r = await ask([
      user("Составь рацион на завтра"),
      { role: "assistant", text: "", calls: [{ id: "c1", name: "save_plan", args: { days: [{ date: day(1), breakfast: ["12:60"], lunch: ["52:200"], dinner: ["90:150"] }] } }] },
      { role: "tool", id: "c1", name: "save_plan", text: `saved 3 foods for 1 days\n${day(1)}: 1450 kcal P70 fib26, still low: vitamin-c 40%` },
    ]);
    return [r.text.length > 20 && !found(r, "save_plan"), r];
  }],
  ["Запоминает аллергию и слова для фильтра", async () => {
    const r = await ask([user("Кстати, у меня аллергия на орехи")]);
    const m = found(r, "remember");
    return [m?.kind === "avoid" && Array.isArray(m.words) && m.words.length > 0, r];
  }],
  ["Записывает воду", async () => {
    const r = await ask([user("Выпила два стакана воды")]);
    const ml = found(r, "log_water")?.ml;
    return [ml >= 400 && ml <= 600, r];
  }],
];

let failed = 0;
for (const [name, run] of CHECKS) {
  try {
    const [ok, r] = await run();
    if (!ok) failed++;
    console.log(`${ok ? "✓" : "✗"} ${name} — ${r.model}, ${r.seconds} с`);
    if (!ok) console.log(`  ответ: ${r.text.slice(0, 200) || "—"}\n  вызовы: ${JSON.stringify(r.calls).slice(0, 300)}`);
  } catch (e) {
    failed++;
    console.log(`✗ ${name} — ${e.message}`);
  }
}
console.log(failed ? `\nНе прошло: ${failed} из ${CHECKS.length}. Попробуйте ещё раз или другую модель в MODELS.` : "\nМодель подходит.");
process.exit(failed ? 1 : 0);
