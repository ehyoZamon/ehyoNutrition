// components/settings/privacyPolicy.tsx
// Экран «Политика конфиденциальности» в /settings (#privacy), на английском и русском.
// Текст совпадает с веб-версией (NEXT_PUBLIC_PRIVACY_URL) — при изменении правьте оба места.
"use client";

import { Fragment } from "react";
import { useLocale } from "next-intl";
import styles from "./privacyPolicy.module.css";

type Block = { p: string } | { ul: string[] } | { h3: string };
type Section = { id: string; title: string; blocks: Block[] };
type Policy = {
  effective: string;
  updated: string;
  intro: string[];
  summaryTitle: string;
  summary: string[];
  sections: Section[];
  contactIntro: string;
  emailLabel: string;
  webVersion: string;
};

const CONTACT_NAME = "Mirzobakhtiyor Rahmatov";
const CONTACT_EMAIL = "ehyozamon@gmail.com";

// **текст** — выделение жирным
const POLICY: Record<"en" | "ru", Policy> = {
  en: {
    effective: "Effective date: November 17, 2026",
    updated: "Last updated: December 25, 2026",
    intro: [
      'NutriDiary ("the App", "we", "us") is a nutrition tracking app that helps you explore foods and nutrients, keep a food diary and track water intake. This Privacy Policy explains what information the App handles, how it is used, and what choices you have.',
      "By using the App, you agree to the practices described in this policy. If you do not agree, please do not use the App.",
    ],
    summaryTitle: "Summary",
    summary: [
      "Your personal and diary data is stored **locally on your device**. The App needs no account, and we do not run a server that stores your profile or diary.",
      "The **AI assistant is optional**. Only if you allow diary access does it send a summary of your diary to an AI service, together with your question.",
      "We **do not sell** your data and we **do not show ads**.",
      "Anonymous usage analytics may be collected to improve the App.",
      "You can export or delete your data at any time.",
    ],
    sections: [
      {
        id: "information",
        title: "1. Information the App handles",
        blocks: [
          { h3: "1.1 Information you provide" },
          { p: "During onboarding and in Settings you may enter:" },
          { ul: ["Name (or nickname)", "Gender", "Date of birth", "Weight and height", "Activity level", "Pregnancy or breastfeeding (optional, to adjust daily norms)", "Preferred language"] },
          { p: "In the Food Diary you may add foods and products you eat, with dates and quantities, and water intake entries. In Statistics you may keep a weight history and create a PDF report: the file is made on your device and goes only where you send it." },
          {
            p: "This information is used to calculate your daily nutrient values, your daily water goal and your statistics. It is stored in a local database on your device (SQLite) and is **not transmitted to us**, except for what you allow the AI assistant to use (section 1.5).",
          },
          { h3: "1.2 Notifications" },
          {
            p: "If you enable reminders (for example, water or meal reminders), the App schedules local notifications on your device. Scheduling happens on the device, and no notification content is sent to our servers.",
          },
          { h3: "1.3 Usage analytics" },
          {
            p: "To understand which parts of the App are useful, we may collect anonymous usage events, such as which screens are opened, approximate time spent in the App, and which features are used (for example, adding a food or water entry).",
          },
          {
            p: "This analytics data does not include your name, date of birth, weight, height, pregnancy status or diary contents, and is not used to identify you. Analytics are provided by Google Firebase. You can turn analytics off at any time in Settings.",
          },
          { h3: "1.4 Downloadable food packs" },
          {
            p: "In Settings → Food packs you can download additional food databases. To show the list of packs and download them, the App requests files from a public file hosting service (GitHub Pages). Like any website, the hosting provider receives your device's IP address and basic technical information about the request. No profile, diary or health data is sent. Downloaded packs are stored on your device.",
          },
          { h3: "1.5 AI assistant" },
          {
            p: "The assistant is off until you open the chat and choose how it works. When you send a message, the App sends the text of the conversation to our relay server (Cloudflare Workers), which passes it to an AI provider (currently Groq) and returns the answer.",
          },
          {
            p: "If you **allow diary access**, the App also sends the data needed for the answer: foods, quantities, calories and nutrients from your diary and meal plan, water intake, your gender, age, height, weight and weight history, activity level, pregnancy or breastfeeding if you entered it, and what you asked the assistant to remember, which may include health information such as allergies. The App does not add your name, date of birth, contact details or any account identifier. Without your permission, only the text of the conversation is sent.",
          },
          {
            p: "Our relay server does not store or log the content of messages. Like any server, it receives your IP address, which is used to limit the number of requests. Cloudflare and the AI provider process requests under their own terms. The chat history and the assistant's memory are stored only on your device; exported backups include the memory. You can clear the chat, delete anything from memory or turn diary access off at any time in the chat (Memory).",
          },
          {
            p: "AI answers can be wrong. Do not send information you do not want to share, and do not rely on the assistant for allergies or medical decisions.",
          },
          { h3: "1.6 Information we do not collect" },
          {
            p: "We do not collect your precise location, contacts, photos, camera data or payment information. **Microphone.** It turns on only when you tap the microphone button to log food or dictate a message. Speech is turned into text by the speech recognition service of your phone (usually Google), which may process the audio on its servers under its own privacy policy. The App receives only the text and does not record or store the audio.",
          },
        ],
      },
      {
        id: "use",
        title: "2. How we use information",
        blocks: [
          { p: "We use the information described above only to:" },
          {
            ul: [
              "Provide the App's features: diary, nutrient calculations, water goals, statistics and reminders",
              "Personalize values, for example daily nutrient values based on your profile",
              "Understand usage in aggregate and fix problems",
              "Improve the App's content and design",
            ],
          },
          { p: "We do not use your information for advertising, and we do not sell it." },
        ],
      },
      {
        id: "sharing",
        title: "3. Sharing of information",
        blocks: [
          { p: "We do not sell, rent or trade your personal information. We may share limited data only in these cases:" },
          {
            ul: [
              "**Service providers:** the analytics provider named in section 1.3, strictly to process anonymous usage events.",
              "**AI assistant:** Cloudflare and the AI provider named in section 1.5, only to answer the messages you send.",
              "**Legal reasons:** if required by law or to protect rights and safety.",
            ],
          },
          { p: "Your profile and diary data stay on your device unless you export them yourself or allow the AI assistant to use them." },
        ],
      },
      {
        id: "security",
        title: "4. Data storage, backup and security",
        blocks: [
          {
            ul: [
              "Data is stored in a local database on your device. Its protection depends in part on your device security (screen lock, encryption, system updates).",
              "The App offers **export and import** of your data so you can create a backup. Exported files are saved where you choose, and you are responsible for keeping them safe.",
              "No method of electronic storage is completely secure, and we cannot guarantee absolute security.",
            ],
          },
        ],
      },
      {
        id: "retention",
        title: "5. Data retention and deletion",
        blocks: [
          {
            ul: [
              "Your data remains on your device until you delete it.",
              "You can remove entries inside the App, or remove all App data by clearing the App's storage in Android settings or by uninstalling the App.",
              "Because we do not hold your profile or diary data on our servers, we cannot recover it if it is deleted. Use the export feature to keep a backup.",
              "For questions about analytics data, contact us using the details in section 10.",
            ],
          },
        ],
      },
      {
        id: "rights",
        title: "6. Your choices and rights",
        blocks: [
          { p: "You can:" },
          {
            ul: [
              "Edit or delete your profile and diary entries in the App",
              "Export or import your data",
              "Grant or revoke the notification permission at any time",
              "Allow or turn off the AI assistant's access to your diary, and delete its memory",
              "Contact us about information or deletion related to analytics data",
            ],
          },
          {
            p: "Depending on where you live (for example, the EU/EEA or the UK), you may have additional rights such as access, correction, deletion, restriction, objection and portability. To exercise them, contact us using the details below.",
          },
        ],
      },
      {
        id: "children",
        title: "7. Children's privacy",
        blocks: [
          {
            p: "The App is not directed to children under 13, and we do not knowingly collect personal information from them. If you believe a child has provided information, please contact us and we will take appropriate steps.",
          },
        ],
      },
      {
        id: "health",
        title: "8. Health disclaimer",
        blocks: [
          {
            p: "NutriDiary provides general nutrition information for educational purposes. It is **not medical advice** and does not replace consultation with a doctor or qualified dietitian. Nutrient values are approximate and based on third-party food databases. Consult a professional before making significant changes to your diet.",
          },
        ],
      },
      {
        id: "changes",
        title: "9. Changes to this policy",
        blocks: [
          {
            p: 'We may update this Privacy Policy from time to time. The "Last updated" date at the top shows the latest version. Significant changes will be reflected on this page. Continued use of the App after changes means you accept the updated policy.',
          },
        ],
      },
    ],
    contactIntro: "If you have questions about this Privacy Policy or your data, contact:",
    emailLabel: "Email",
    webVersion: "Open the web version",
  },

  ru: {
    effective: "Дата вступления в силу: 17 ноября 2026 г.",
    updated: "Последнее обновление: 25 декабря 2026 г.",
    intro: [
      "NutriDiary («Приложение», «мы») — приложение для учёта питания: оно помогает изучать продукты и нутриенты, вести дневник питания и отслеживать потребление воды. Эта Политика конфиденциальности объясняет, какие данные обрабатывает Приложение, как они используются и какой у вас есть выбор.",
      "Пользуясь Приложением, вы соглашаетесь с порядком, описанным в этой политике. Если вы не согласны, пожалуйста, не используйте Приложение.",
    ],
    summaryTitle: "Кратко",
    summary: [
      "Ваши личные данные и дневник хранятся **локально на вашем устройстве**. Аккаунт не нужен, и у нас нет сервера, на котором хранятся ваш профиль или дневник.",
      "**ИИ-помощник необязателен**. Сводка дневника отправляется ИИ-сервису вместе с вашим вопросом, только если вы разрешили доступ к дневнику.",
      "Мы **не продаём** ваши данные и **не показываем рекламу**.",
      "Для улучшения Приложения может собираться анонимная статистика использования.",
      "Вы можете экспортировать или удалить свои данные в любой момент.",
    ],
    sections: [
      {
        id: "information",
        title: "1. Какие данные обрабатывает Приложение",
        blocks: [
          { h3: "1.1 Данные, которые вы вводите" },
          { p: "При первом запуске и в Настройках вы можете указать:" },
          { ul: ["Имя (или псевдоним)", "Пол", "Дату рождения", "Вес и рост", "Уровень активности", "Беременность или кормление грудью (по желанию, чтобы уточнить нормы)", "Язык интерфейса"] },
          { p: "В Дневнике питания вы можете добавлять съеденные продукты с датой и количеством, а также записи о выпитой воде. В Статистике можно вести историю веса и сделать отчёт в PDF: файл создаётся на устройстве и уходит только туда, куда вы его отправите." },
          {
            p: "Эти данные используются для расчёта ваших дневных норм нутриентов, нормы воды и статистики. Они хранятся в локальной базе данных на вашем устройстве (SQLite) и **нам не передаются**, кроме того, что вы разрешили использовать ИИ-помощнику (раздел 1.5).",
          },
          { h3: "1.2 Уведомления" },
          {
            p: "Если вы включите напоминания (например, о воде или приёмах пищи), Приложение запланирует локальные уведомления на вашем устройстве. Планирование происходит на устройстве, и содержимое уведомлений на наши серверы не отправляется.",
          },
          { h3: "1.3 Статистика использования" },
          {
            p: "Чтобы понимать, какие части Приложения полезны, мы можем собирать анонимные события использования: какие экраны открываются, примерное время в Приложении и какие функции используются (например, добавление продукта или записи о воде).",
          },
          {
            p: "Эти данные не включают ваше имя, дату рождения, вес, рост, сведения о беременности или содержимое дневника и не используются для вашей идентификации. Статистику обрабатывает Google Firebase. Её можно отключить в любой момент в Настройках.",
          },
          { h3: "1.4 Скачиваемые пакеты продуктов" },
          {
            p: "В разделе «Настройки → Пакеты продуктов» можно скачать дополнительные базы продуктов. Чтобы показать список пакетов и скачать их, Приложение запрашивает файлы с публичного файлового хостинга (GitHub Pages). Как и любой сайт, хостинг получает IP-адрес вашего устройства и базовые технические сведения о запросе. Данные профиля, дневника и здоровья не передаются. Скачанные пакеты хранятся на вашем устройстве.",
          },
          { h3: "1.5 ИИ-помощник" },
          {
            p: "Помощник не работает, пока вы не откроете чат и не выберете режим. Когда вы отправляете сообщение, Приложение передаёт текст переписки на наш промежуточный сервер (Cloudflare Workers), а он — поставщику ИИ (сейчас это Groq) и возвращает ответ.",
          },
          {
            p: "Если вы **разрешили доступ к дневнику**, Приложение отправляет и данные, нужные для ответа: продукты, количество, калории и нутриенты из дневника и плана питания, выпитую воду, пол, возраст, рост, вес и его историю, уровень активности, беременность или кормление, если вы их указали, а также то, что вы просили помощника запомнить, — это могут быть и сведения о здоровье, например аллергии. Имя, дату рождения, контакты и идентификаторы аккаунта Приложение не добавляет. Без разрешения отправляется только текст переписки.",
          },
          {
            p: "Промежуточный сервер не хранит и не записывает содержимое сообщений. Как и любой сервер, он получает ваш IP-адрес: по нему ограничивается число запросов. Cloudflare и поставщик ИИ обрабатывают запросы по своим условиям. История чата и память помощника хранятся только на вашем устройстве; память входит в экспортируемую резервную копию. Очистить чат, удалить что-либо из памяти или отключить доступ к дневнику можно в любой момент в чате («Память»).",
          },
          {
            p: "Ответы ИИ могут быть ошибочными. Не отправляйте того, чем не хотите делиться, и не полагайтесь на помощника в вопросах аллергии и лечения.",
          },
          { h3: "1.6 Что мы не собираем" },
          {
            p: "Мы не собираем ваше точное местоположение, контакты, фотографии, данные камеры и платёжную информацию. **Микрофон.** Он включается, только когда вы нажимаете кнопку микрофона, чтобы записать еду или продиктовать сообщение. Речь в текст превращает служба распознавания вашего телефона (обычно Google); она может обрабатывать звук на своих серверах по своей политике конфиденциальности. Приложение получает только текст, звук не записывает и не хранит.",
          },
        ],
      },
      {
        id: "use",
        title: "2. Как мы используем данные",
        blocks: [
          { p: "Мы используем описанные выше данные только для того, чтобы:" },
          {
            ul: [
              "Обеспечивать работу функций Приложения: дневника, расчёта нутриентов, нормы воды, статистики и напоминаний",
              "Персонализировать значения, например дневные нормы нутриентов по вашему профилю",
              "Понимать использование Приложения в обобщённом виде и исправлять ошибки",
              "Улучшать содержание и дизайн Приложения",
            ],
          },
          { p: "Мы не используем ваши данные для рекламы и не продаём их." },
        ],
      },
      {
        id: "sharing",
        title: "3. Передача данных",
        blocks: [
          {
            p: "Мы не продаём, не сдаём в аренду и не обмениваем ваши персональные данные. Ограниченный объём данных может передаваться только в следующих случаях:",
          },
          {
            ul: [
              "**Поставщики услуг:** поставщик аналитики, указанный в разделе 1.3, — исключительно для обработки анонимных событий использования.",
              "**ИИ-помощник:** Cloudflare и поставщик ИИ, указанные в разделе 1.5, — только чтобы ответить на ваши сообщения.",
              "**Требования закона:** если этого требует закон или это необходимо для защиты прав и безопасности.",
            ],
          },
          { p: "Ваш профиль и дневник остаются на устройстве, если вы сами не экспортируете их и не разрешите использовать их ИИ-помощнику." },
        ],
      },
      {
        id: "security",
        title: "4. Хранение, резервное копирование и безопасность",
        blocks: [
          {
            ul: [
              "Данные хранятся в локальной базе данных на вашем устройстве. Их защита отчасти зависит от защиты самого устройства (блокировка экрана, шифрование, обновления системы).",
              "Приложение поддерживает **экспорт и импорт** данных, чтобы вы могли сделать резервную копию. Экспортированные файлы сохраняются туда, куда вы выберете, и вы отвечаете за их сохранность.",
              "Ни один способ электронного хранения не является полностью безопасным, и мы не можем гарантировать абсолютную защиту.",
            ],
          },
        ],
      },
      {
        id: "retention",
        title: "5. Срок хранения и удаление данных",
        blocks: [
          {
            ul: [
              "Ваши данные остаются на устройстве, пока вы их не удалите.",
              "Вы можете удалять записи в Приложении или удалить все данные Приложения, очистив его хранилище в настройках Android или удалив Приложение.",
              "Так как мы не храним ваш профиль и дневник на своих серверах, мы не сможем восстановить их после удаления. Используйте экспорт, чтобы сохранить резервную копию.",
              "По вопросам о данных аналитики свяжитесь с нами по контактам из раздела 10.",
            ],
          },
        ],
      },
      {
        id: "rights",
        title: "6. Ваш выбор и права",
        blocks: [
          { p: "Вы можете:" },
          {
            ul: [
              "Изменять или удалять профиль и записи дневника в Приложении",
              "Экспортировать и импортировать свои данные",
              "В любой момент выдавать и отзывать разрешение на уведомления",
              "Разрешить или отключить доступ ИИ-помощника к дневнику и удалить его память",
              "Обратиться к нам по вопросам о данных аналитики или их удалении",
            ],
          },
          {
            p: "В зависимости от места проживания (например, ЕС/ЕЭЗ или Великобритания) у вас могут быть дополнительные права: на доступ, исправление, удаление, ограничение обработки, возражение и переносимость данных. Чтобы ими воспользоваться, свяжитесь с нами по контактам ниже.",
          },
        ],
      },
      {
        id: "children",
        title: "7. Конфиденциальность детей",
        blocks: [
          {
            p: "Приложение не предназначено для детей младше 13 лет, и мы сознательно не собираем их персональные данные. Если вы считаете, что ребёнок передал нам данные, свяжитесь с нами, и мы примем необходимые меры.",
          },
        ],
      },
      {
        id: "health",
        title: "8. Отказ от ответственности (здоровье)",
        blocks: [
          {
            p: "NutriDiary предоставляет общую информацию о питании в ознакомительных целях. Это **не медицинская консультация**, и она не заменяет консультацию врача или квалифицированного диетолога. Значения нутриентов приблизительны и основаны на сторонних базах данных о продуктах. Перед существенными изменениями в питании проконсультируйтесь со специалистом.",
          },
        ],
      },
      {
        id: "changes",
        title: "9. Изменения политики",
        blocks: [
          {
            p: "Мы можем время от времени обновлять эту Политику конфиденциальности. Дата «Последнее обновление» вверху показывает актуальную версию. Существенные изменения будут отражены на этой странице. Продолжая пользоваться Приложением после изменений, вы принимаете обновлённую политику.",
          },
        ],
      },
    ],
    contactIntro: "Если у вас есть вопросы об этой Политике конфиденциальности или о ваших данных, напишите:",
    emailLabel: "Эл. почта",
    webVersion: "Открыть веб-версию",
  },
};

/** **жирный** -> <strong> */
function rich(text: string) {
  return text.split(/\*\*(.+?)\*\*/g).map((part, i) =>
    i % 2 === 1 ? <strong key={i}>{part}</strong> : <Fragment key={i}>{part}</Fragment>
  );
}

export default function PrivacyPolicy() {
  const locale = useLocale();
  const policy = POLICY[locale === "ru" ? "ru" : "en"];
  const webUrl = process.env.NEXT_PUBLIC_PRIVACY_URL;

  return (
    <article className={styles["policy"]} lang={locale === "ru" ? "ru" : "en"}>
      <p className={styles["dates"]}>
        <span>{policy.effective}</span>
        <span>{policy.updated}</span>
      </p>

      {policy.intro.map((text, i) => (
        <p key={i}>{text}</p>
      ))}

      <section className={styles["summary"]} aria-labelledby="privacy-summary">
        <h2 id="privacy-summary">{policy.summaryTitle}</h2>
        <ul>
          {policy.summary.map((text, i) => (
            <li key={i}>{rich(text)}</li>
          ))}
        </ul>
      </section>

      {policy.sections.map((section) => (
        <section key={section.id} aria-labelledby={`privacy-${section.id}`}>
          <h2 id={`privacy-${section.id}`}>{section.title}</h2>
          {section.blocks.map((block, i) =>
            "h3" in block ? (
              <h3 key={i}>{block.h3}</h3>
            ) : "ul" in block ? (
              <ul key={i}>
                {block.ul.map((item, j) => (
                  <li key={j}>{rich(item)}</li>
                ))}
              </ul>
            ) : (
              <p key={i}>{rich(block.p)}</p>
            )
          )}
        </section>
      ))}

      <section aria-labelledby="privacy-contact">
        <h2 id="privacy-contact">{locale === "ru" ? "10. Контакты" : "10. Contact us"}</h2>
        <p>{policy.contactIntro}</p>
        <address className={styles["address"]}>
          {CONTACT_NAME}
          <br />
          {policy.emailLabel}: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
        </address>
      </section>

      {webUrl && (
        <a className={styles["web-link"]} href={webUrl} target="_blank" rel="noopener noreferrer">
          {policy.webVersion}
        </a>
      )}
    </article>
  );
}