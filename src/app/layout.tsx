import type { Metadata, Viewport } from "next";
// Шрифты берутся из npm-пакетов и собираются локально: сборка не ходит
// на fonts.googleapis.com / fonts.gstatic.com и работает офлайн
import LanguageProvider from "@/components/LanguageProvider";
import "./globals.css";
import DBProvider from './providers/DBProvider';
import NativeInit from "@/components/NativeInit";
import SystemBarOverlays from "@/components/SystemBarOverlays";
import AddFoodProvider from "@/components/food-diary/addFoodProvider";
import SplashGate from "@/components/SplashGate";
import BackButtonHandler from "@/components/BackButtonHandler";
import PageTransitionProvider from "@/components/pageTransition/PageTransition";
import PagePrefetcher from "@/components/pageTransition/PagePrefetcher";
import AnalyticsTracker from "@/components/AnalyticsTracker";
import BottomNav from "@/components/bottomNav/BottomNav";
import { Signika, Inter } from "next/font/google";
import MealReminderSync from "@/components/MealReminderSync";

const signika = Signika({
  subsets: ["latin"],
  weight: ["400", "700"],
  variable: "--font-signika",
});

const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "600", "700"],
  variable: "--font-inter",
});

// width=device-width вместо width=375: фиксированная ширина заставляла WebView
// масштабировать страницу и пересчитывать layout при фокусе на input.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  title: "Ehyo Nutrition App",
  description: "Ehyo - nutrition app",
  keywords: ["nutrition app", "ehyo", "nutritions", "healthy food"],
  authors: [{ name: "Ehyo Team" }],
  robots: "index, follow",
  other: {
    copyright: "© 2026 Ehyo",
  },
  openGraph: {
    title: "Ehyo Nutrition App",
    description: "Nutrition App - planning healthy food ",
    url: "https://ehyo.com",
    siteName: "Ehyo",
    images: [
      {
        url: "/android-chrome-192x192.png",
        alt: "Ehyo Logo",
      },
    ],
    type: "website",
  },
  icons: {
    icon: "/favicon.ico",
    apple: "/apple-touch-icon.png",
  },
};

// Стиль приложения: "eco" — эко, "classic" — прежний. Оба лежат в globals.css.
const APP_STYLE: "eco" | "classic" = "eco";

const THEME_BOOT_SCRIPT =
  "try{var p=localStorage.getItem('app_theme');" +
  "if(p==='dark'||(p!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches))" +
  "document.documentElement.classList.add('dark')}catch(e){}";

// Сезонное оформление (lib/decor.ts): вставляет сохранённый CSS токенов до первой
// отрисовки, если декор включён и сегодня в его датах. Ключи — как в lib/decor.ts.
const DECOR_BOOT_SCRIPT =
  "try{if(localStorage.getItem('decor_enabled')!=='0'){" +
  "var w=(localStorage.getItem('decor_window')||'').split('|'),d=new Date()," +
  "t=d.getFullYear()+'-'+('0'+(d.getMonth()+1)).slice(-2)+'-'+('0'+d.getDate()).slice(-2);" +
  "var c=localStorage.getItem('decor_css');" +
  "if(c&&w[0]&&w[0]<=t&&t<=w[1]){var s=document.createElement('style');s.id='decor-tokens';" +
  "s.textContent=c;document.head.appendChild(s)}}}catch(e){}";

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" data-style={APP_STYLE} suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content="light dark" />
        {/* Тема до первой отрисовки: без вспышки светлого фона. Логика та же,
            что в applyTheme (components/NativeInit.tsx), ключ — app_theme. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        {/* Сезонное оформление до первой отрисовки (см. lib/decor.ts) */}
        <script dangerouslySetInnerHTML={{ __html: DECOR_BOOT_SCRIPT }} />
      </head>
      <body>
        <NativeInit />
        <BackButtonHandler />
        <SystemBarOverlays />
        <DBProvider>
          <LanguageProvider>
            <AddFoodProvider>
              <SplashGate />
              <PagePrefetcher />
              <AnalyticsTracker />
              <MealReminderSync />
              <PageTransitionProvider>
                {children}
                {/* Один навбар на всё приложение: не перерисовывается и не
                    анимируется при переходах. Рендерится порталом в body. */}
                <BottomNav />
              </PageTransitionProvider>
            </AddFoodProvider>
          </LanguageProvider>
        </DBProvider>
      </body>
    </html>
  );
}