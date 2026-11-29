// lib/idlePreload.ts
//
// Ленивая загрузка тяжёлых компонентов (шторки, графики) через next/dynamic
// убирает их код из стартового бандла страницы. Чтобы первое открытие шторки
// не ждало загрузки её кода, этот хук подгружает нужные чанки заранее —
// когда страница уже отрисовалась и браузер свободен.

import { useEffect } from "react";

type Loader = () => Promise<unknown>;

const loaded = new Set<Loader>();

export function useIdlePreload(loaders: readonly Loader[], delayMs = 1200): void {
  useEffect(() => {
    const run = () => {
      for (const load of loaders) {
        if (loaded.has(load)) continue;
        loaded.add(load);
        load().catch(() => loaded.delete(load)); // не вышло — попробуем при следующем монтировании
      }
    };

    const ric = (window as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
      .requestIdleCallback;
    const timer = setTimeout(() => {
      if (ric) ric(run, { timeout: 3000 });
      else run();
    }, delayMs);
    return () => clearTimeout(timer);
    // loaders — модульные константы, список не меняется
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
