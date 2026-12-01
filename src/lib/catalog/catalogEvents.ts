// lib/catalog/catalogEvents.ts
//
// Версия содержимого базы каталога. Растёт, когда в базу импортировали пакет
// продуктов (или база пересобрана после удаления пакета). Модули с кешами
// регистрируют сброс через onCatalogChanged(), экраны перечитывают данные
// через useCatalogVersion() (добавляют её в deps своих эффектов).

import { useEffect, useState } from "react";

let version = 0;
const resetters = new Set<() => void>();
const listeners = new Set<() => void>();

export const getCatalogVersion = () => version;

/** Регистрирует сброс модульного кеша при изменении каталога. */
export function onCatalogChanged(reset: () => void): void {
  resetters.add(reset);
}

export function notifyCatalogChanged(): void {
  version += 1;
  resetters.forEach((r) => {
    try {
      r();
    } catch (e) {
      console.error("[catalog] сброс кеша:", e);
    }
  });
  listeners.forEach((l) => l());
}

export function useCatalogVersion(): number {
  const [v, setV] = useState(version);
  useEffect(() => {
    const l = () => setV(version);
    listeners.add(l);
    l(); // версия могла измениться между рендером и подпиской
    return () => {
      listeners.delete(l);
    };
  }, []);
  return v;
}
