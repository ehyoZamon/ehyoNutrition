// components/NativeInit.tsx
"use client";

import { useEffect } from "react";
import { Capacitor, SystemBars, SystemBarsStyle } from "@capacitor/core";
import { Keyboard } from "@capacitor/keyboard";
import { initDecor } from "@/lib/decor";

// ---------- Тема ----------
// Выбор хранится в localStorage (как язык), класс .dark на <html> включает
// тёмную палитру из app/globals.css. Первый раз класс ставит inline-скрипт
// в app/layout.tsx до отрисовки, поэтому при запуске нет «вспышки» светлой темы.
export type ThemePreference = "system" | "light" | "dark";
export const THEME_STORAGE_KEY = "app_theme";
const THEME_EVENT = "app-theme-change";
const DARK_QUERY = "(prefers-color-scheme: dark)";

export function getThemePreference(): ThemePreference {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

export function setThemePreference(pref: ThemePreference) {
  try {
    if (pref === "system") localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    // localStorage недоступен — тема применится только до перезапуска
  }
  window.dispatchEvent(new Event(THEME_EVENT));
}

function applyTheme() {
  const pref = getThemePreference();
  const dark = pref === "dark" || (pref === "system" && window.matchMedia(DARK_QUERY).matches);
  document.documentElement.classList.toggle("dark", dark);

  // Значки статус-бара: светлые на тёмной теме, тёмные на светлой.
  // Меняется только цвет значков, insets не пересчитываются.
  if (Capacitor.isNativePlatform()) {
    SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(() => {});
  }
}

const NativeInit = () => {
  // Сезонное оформление: применить сохранённое и проверить обновления на CDN
  useEffect(() => initDecor(), []);

  // Тема: применяем при старте, при смене настройки и при смене системной темы
  useEffect(() => {
    applyTheme();
    const media = window.matchMedia(DARK_QUERY);
    media.addEventListener("change", applyTheme);
    window.addEventListener(THEME_EVENT, applyTheme);
    return () => {
      media.removeEventListener("change", applyTheme);
      window.removeEventListener(THEME_EVENT, applyTheme);
    };
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    // Статус-бар (overlay) настраивается в capacitor.config.ts,
    // здесь его повторно не трогаем — иначе WebView пересчитывает insets дважды.
    const root = document.documentElement;
    const handles: Promise<{ remove: () => Promise<void> }>[] = [
      Keyboard.addListener("keyboardWillShow", () => root.classList.add("keyboard-open")),
      Keyboard.addListener("keyboardWillHide", () => root.classList.remove("keyboard-open")),
    ];

    return () => {
      handles.forEach((h) => h.then((l) => l.remove()).catch(() => {}));
      root.classList.remove("keyboard-open");
    };
  }, []);

  return null;
};

export default NativeInit;
