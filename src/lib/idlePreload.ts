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
    const ric = (window as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
      .requestIdleCallback;
    const whenIdle = (cb: () => void) => (ric ? ric(cb, { timeout: 3000 }) : setTimeout(cb, 50));

    // По одному, каждый — в своём свободном окне: запуск всех сразу подвешивал бы экран
    let cancelled = false;
    const run = async () => {
      if (cancelled) return;
      const load = loaders.find((l) => !loaded.has(l));
      if (!load) return;
      loaded.add(load);
      await load().catch(() => loaded.delete(load)); // не вышло — попробуем при следующем запуске
      if (loaded.has(load)) whenIdle(run);
    };

    const timer = setTimeout(() => whenIdle(run), delayMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // loaders — модульные константы, список не меняется
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
