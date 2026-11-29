import { Suspense } from "react";
import VitaminInfoClient from "./VitaminInfoClient";

// Одна статическая страница: /vitamins/vitaminInfo?slug=<slug>
// Статью клиент читает из справочной базы каталога по ?slug= (lib/details.ts) —
// раньше все статьи на обоих языках встраивались в саму страницу при сборке.
// useSearchParams() требует Suspense при статическом экспорте.
export default function VitaminInfoPage() {
  return (
    <Suspense fallback={null}>
      <VitaminInfoClient />
    </Suspense>
  );
}
