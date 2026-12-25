// lib/report.ts
// Отчёт о питании за 30 дней в PDF. Страницы рисуются на canvas и вкладываются
// в файл картинками: так не нужны ни библиотека, ни встроенные шрифты с кириллицей.
// Всё происходит на телефоне, файл уходит только туда, куда человек его отправит.

import { addDays, format } from "date-fns";
import { ru as ruDates, enUS } from "date-fns/locale";
import { shareFile } from "@/lib/backup";
import { ageOf, loadDays, summarize, ymd, type DayInsight } from "@/lib/assistant/diaryInsight";
import { estimateDailyKcal, getUserProfile, lifeStageOf } from "@/lib/userProfile";
import { calcWaterGoalMl, getWaterInRange } from "@/lib/water";
import { getWeights } from "@/lib/weightLog";

const DAYS = 30;
// A4 при 150 точках на дюйм
const W = 1240;
const H = 1754;
const M = 90;
const COLOR = { text: "#2a3324", soft: "#667060", line: "#d9ddd2", green: "#5d8a4a", pale: "#e9eee2", warn: "#b3552e" };

const TEXT = {
  ru: {
    title: "Отчёт о питании",
    gender: { male: "мужчина", female: "женщина" },
    age: (n: number) => `возраст ${n}`,
    kg: "кг",
    cm: "см",
    stage: {
      pregnant1: "беременность, 1-й триместр",
      pregnant2: "беременность, 2-й триместр",
      pregnant3: "беременность, 3-й триместр",
      lactating: "кормление грудью",
    },
    logged: "Дней с записями",
    avg: "В среднем за день с записями",
    kcal: "ккал",
    protein: "Белки",
    fat: "Жиры",
    carbs: "Углеводы",
    fiber: "Клетчатка",
    water: "Вода",
    g: "г",
    ml: "мл",
    byDay: "Калории по дням",
    need: (n: string) => `пунктир — расчётная потребность, около ${n} ккал`,
    topKcal: "Больше всего калорий дают",
    topDays: "Чаще всего в рационе",
    days: "дн.",
    nutrients: "Витамины и минералы, средний % нормы",
    nutrientsNote: "Норма учитывает пол, возраст и особый период. Каждый день засчитан не более чем на 100 %.",
    noNutrients: "Данных о нутриентах недостаточно.",
    over: "Выше безопасного предела",
    weight: "Вес",
    notes: [
      "Записи человек вносил сам, поэтому здесь может быть не вся еда.",
      "Состав продуктов справочный, домашние блюда рассчитаны по типовым рецептам.",
      "Добавки и лекарства не учтены. Это не медицинский документ и не диагноз.",
    ],
    page: (n: number, all: number) => `NutriDiary · страница ${n} из ${all}`,
    file: "nutridiary-otchet",
  },
  en: {
    title: "Nutrition report",
    gender: { male: "male", female: "female" },
    age: (n: number) => `age ${n}`,
    kg: "kg",
    cm: "cm",
    stage: {
      pregnant1: "pregnancy, 1st trimester",
      pregnant2: "pregnancy, 2nd trimester",
      pregnant3: "pregnancy, 3rd trimester",
      lactating: "breastfeeding",
    },
    logged: "Days logged",
    avg: "Average per logged day",
    kcal: "kcal",
    protein: "Protein",
    fat: "Fat",
    carbs: "Carbs",
    fiber: "Fiber",
    water: "Water",
    g: "g",
    ml: "ml",
    byDay: "Calories by day",
    need: (n: string) => `dashed line: estimated need, about ${n} kcal`,
    topKcal: "Most calories come from",
    topDays: "Eaten most often",
    days: "days",
    nutrients: "Vitamins and minerals, average % of the daily norm",
    nutrientsNote: "Norms account for gender, age and life stage. Each day counts for no more than 100%.",
    noNutrients: "Not enough nutrient data.",
    over: "Above the safe limit",
    weight: "Weight",
    notes: [
      "The person logged the entries themselves, so some food may be missing.",
      "Food composition is reference data; home dishes are based on typical recipes.",
      "Supplements and medicines are not included. This is not a medical document or a diagnosis.",
    ],
    page: (n: number, all: number) => `NutriDiary · page ${n} of ${all}`,
    file: "nutridiary-report",
  },
};

type Pen = {
  c: CanvasRenderingContext2D;
  /** Пишет строку; если не помещается в max — обрезает многоточием. */
  text: (s: string, x: number, y: number, o?: { size?: number; bold?: boolean; color?: string; align?: CanvasTextAlign; max?: number }) => void;
};

function newPage(): { canvas: HTMLCanvasElement; pen: Pen } {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext("2d");
  if (!c) throw new Error("[report] canvas недоступен");
  c.fillStyle = "#ffffff";
  c.fillRect(0, 0, W, H);
  return {
    canvas,
    pen: {
      c,
      text(s, x, y, { size = 26, bold = false, color = COLOR.text, align = "left", max } = {}) {
        c.font = `${bold ? "700" : "400"} ${size}px system-ui, Roboto, Arial, sans-serif`;
        c.fillStyle = color;
        c.textAlign = align;
        let out = s;
        while (max && out.length > 4 && c.measureText(out).width > max) out = `${out.slice(0, -2).trimEnd()}…`;
        c.fillText(out, x, y);
      },
    },
  };
}

/** false — за 30 дней нет ни одной записи, отчёт не из чего делать. */
export async function shareMonthReport(locale: string, nutrientName: (slug: string) => string): Promise<boolean> {
  const T = TEXT[locale === "ru" ? "ru" : "en"];
  const dates = locale === "ru" ? ruDates : enUS;
  const now = new Date();
  const from = addDays(now, 1 - DAYS);
  const profile = await getUserProfile();
  const days = await loadDays(ymd(from), ymd(now), locale, profile);
  const s = summarize(days, DAYS);
  if (s.loggedDays === 0) return false;
  const [water, weights] = await Promise.all([getWaterInRange(ymd(from), ymd(now)), getWeights(ymd(addDays(now, -90)))]);

  const num = (n: number) => n.toLocaleString(locale, { maximumFractionDigits: 1 });
  const short = (date: string) => format(new Date(`${date}T00:00:00`), "d MMM", { locale: dates });

  // ---------- Страница 1 ----------
  const one = newPage();
  const { c, text } = one.pen;
  text(T.title, M, 130, { size: 50, bold: true });
  text(`${format(from, "d MMMM", { locale: dates })} — ${format(now, "d MMMM yyyy", { locale: dates })}`, M, 178, { color: COLOR.soft });
  const age = ageOf(profile, now);
  const stage = lifeStageOf(profile);
  const person = profile
    ? [
        profile.name,
        T.gender[profile.gender],
        age !== null ? T.age(age) : "",
        profile.heightCm ? `${profile.heightCm} ${T.cm}` : "",
        profile.weightKg ? `${num(profile.weightKg)} ${T.kg}` : "",
        stage ? T.stage[stage] : "",
      ].filter(Boolean).join(", ")
    : "";
  text(person, M, 236, { size: 28, max: W - 2 * M });

  const waterDays = Array.from(water.values()).filter((ml) => ml > 0);
  const waterAvg = waterDays.length ? Math.round(waterDays.reduce((a, b) => a + b, 0) / waterDays.length) : 0;
  text(T.avg, M, 320, { size: 30, bold: true });
  text(`${T.logged}: ${s.loggedDays} / ${DAYS}`, W - M, 320, { color: COLOR.soft, align: "right" });
  const facts: [string, string][] = [
    [T.kcal, num(s.kcal)],
    [T.protein, `${s.protein} ${T.g}`],
    [T.fat, `${s.fat} ${T.g}`],
    [T.carbs, `${s.carbs} ${T.g}`],
    [T.fiber, `${s.fiber} ${T.g}`],
    [T.water, waterAvg ? `${num(waterAvg)} ${T.ml}` : "—"],
  ];
  const cell = (W - 2 * M) / facts.length;
  facts.forEach(([label, value], i) => {
    text(value, M + i * cell, 385, { size: 34, bold: true, max: cell - 14 });
    text(label, M + i * cell, 420, { size: 22, color: COLOR.soft, max: cell - 14 });
  });
  if (waterAvg) text(`/ ${num(calcWaterGoalMl(profile))} ${T.ml}`, M + 5 * cell, 448, { size: 20, color: COLOR.soft });

  drawDays(one.pen, days, from, estimateDailyKcal(profile, now), T, short, num);

  const half = (W - 2 * M - 60) / 2;
  const table = (title: string, rows: [string, string][], x: number) => {
    text(title, x, 1130, { size: 28, bold: true, max: half });
    rows.forEach(([name, value], i) => {
      const y = 1184 + i * 50;
      text(name, x, y, { max: half - 110 });
      text(value, x + half, y, { align: "right" });
      c.fillStyle = COLOR.line;
      c.fillRect(x, y + 16, half, 1);
    });
  };
  table(T.topKcal, s.topKcal.map((f) => [f.name, `${f.share} %`]), M);
  table(T.topDays, s.topDays.map((f) => [f.name, `${f.days} ${T.days}`]), M + half + 60);
  T.notes.forEach((n, i) => text(n, M, 1545 + i * 34, { size: 22, color: COLOR.soft, max: W - 2 * M }));

  // ---------- Страница 2 ----------
  const two = newPage();
  const p2 = two.pen;
  p2.text(T.nutrients, M, 130, { size: 34, bold: true, max: W - 2 * M });
  p2.text(T.nutrientsNote, M, 172, { size: 22, color: COLOR.soft, max: W - 2 * M });
  let y = 240;
  if (s.coverage.length === 0) p2.text(T.noNutrients, M, y);
  const perColumn = Math.ceil(s.coverage.length / 2);
  s.coverage.forEach(([slug, percent], i) => {
    const x = M + (i < perColumn ? 0 : half + 60);
    const rowY = y + (i % perColumn) * 56;
    p2.text(nutrientName(slug), x, rowY, { size: 24, max: half - 100 });
    p2.text(`${percent} %`, x + half, rowY, { size: 24, bold: true, align: "right" });
    p2.c.fillStyle = COLOR.pale;
    p2.c.fillRect(x, rowY + 12, half, 8);
    p2.c.fillStyle = COLOR.green;
    p2.c.fillRect(x, rowY + 12, (half * percent) / 100, 8);
  });
  y += perColumn * 56 + 50;
  if (s.over.length) {
    p2.text(T.over, M, y, { size: 28, bold: true, color: COLOR.warn });
    s.over.slice(0, 6).forEach(([slug, count], i) =>
      p2.text(`${nutrientName(slug)}: ${count} ${T.days}`, M + (i % 2) * (half + 60), y + 46 + Math.floor(i / 2) * 42, { max: half })
    );
    y += 46 + Math.ceil(Math.min(6, s.over.length) / 2) * 42 + 40;
  }
  if (weights.length) {
    p2.text(T.weight, M, y, { size: 28, bold: true });
    // Не больше восьми записей: первая, последняя и равномерно между ними
    const step = Math.max(1, (weights.length - 1) / 7);
    const picked = Array.from(new Set(Array.from({ length: Math.min(8, weights.length) }, (_, i) => Math.round(i * step))));
    picked.forEach((index, i) => {
      const w = weights[index];
      const column = (W - 2 * M) / 4;
      p2.text(short(w.date), M + (i % 4) * column, y + 48 + Math.floor(i / 4) * 86, { size: 22, color: COLOR.soft });
      p2.text(`${num(w.kg)} ${T.kg}`, M + (i % 4) * column, y + 82 + Math.floor(i / 4) * 86, { bold: true });
    });
  }

  const pages = [one, two];
  pages.forEach((p, i) => p.pen.text(T.page(i + 1, pages.length), W / 2, H - 60, { size: 20, color: COLOR.soft, align: "center" }));
  const pdf = buildPdf(pages.map((p) => jpegBytes(p.canvas)));
  await shareFile(`${T.file}-${ymd(now)}.pdf`, pdf, "application/pdf");
  return true;
}

function drawDays(
  { c, text }: Pen,
  days: DayInsight[],
  from: Date,
  need: number | null,
  T: (typeof TEXT)["ru"],
  short: (date: string) => string,
  num: (n: number) => string
) {
  text(T.byDay, M, 540, { size: 30, bold: true });
  if (need) text(T.need(num(need)), W - M, 540, { size: 22, color: COLOR.soft, align: "right" });
  const byDate = new Map(days.map((d) => [d.date, d.kcal]));
  const top = 580;
  const height = 400;
  const max = Math.max(need ?? 0, ...byDate.values(), 1) * 1.08;
  const step = (W - 2 * M) / DAYS;
  for (let i = 0; i < DAYS; i++) {
    const date = ymd(addDays(from, i));
    const h = ((byDate.get(date) ?? 0) / max) * height;
    c.fillStyle = COLOR.green;
    c.fillRect(M + i * step + 4, top + height - h, step - 8, h);
    if (i % 5 === 0 || i === DAYS - 1) {
      const [x, align]: [number, CanvasTextAlign] =
        i === 0 ? [M, "left"] : i === DAYS - 1 ? [W - M, "right"] : [M + i * step + step / 2, "center"];
      text(short(date), x, top + height + 34, { size: 20, color: COLOR.soft, align });
    }
  }
  c.fillStyle = COLOR.line;
  c.fillRect(M, top + height, W - 2 * M, 2);
  if (need) {
    const y = top + height - (need / max) * height;
    c.strokeStyle = COLOR.text;
    c.lineWidth = 2;
    c.setLineDash([10, 8]);
    c.beginPath();
    c.moveTo(M, y);
    c.lineTo(W - M, y);
    c.stroke();
    c.setLineDash([]);
  }
}

function jpegBytes(canvas: HTMLCanvasElement): Uint8Array {
  const binary = atob(canvas.toDataURL("image/jpeg", 0.92).split(",")[1]);
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
}

/** Минимальный PDF: по одной картинке JPEG на страницу A4. */
function buildPdf(images: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let size = 0;
  const push = (part: string | Uint8Array) => {
    const bytes = typeof part === "string" ? enc.encode(part) : part;
    parts.push(bytes);
    size += bytes.length;
  };
  const object = (id: number, dict: string, stream?: Uint8Array) => {
    offsets[id] = size;
    push(`${id} 0 obj\n${dict}\n`);
    if (stream) {
      push("stream\n");
      push(stream);
      push("\nendstream\n");
    }
    push("endobj\n");
  };

  push("%PDF-1.4\n");
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, `<< /Type /Pages /Count ${images.length} /Kids [${images.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}] >>`);
  images.forEach((jpeg, i) => {
    const id = 3 + i * 3;
    object(
      id,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /P ${id + 1} 0 R >> >> /Contents ${id + 2} 0 R >>`
    );
    object(
      id + 1,
      `<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`,
      jpeg
    );
    const draw = enc.encode("q 595 0 0 842 0 0 cm /P Do Q");
    object(id + 2, `<< /Length ${draw.length} >>`, draw);
  });
  const xref = size;
  push(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (let id = 1; id < offsets.length; id++) push(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);

  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
