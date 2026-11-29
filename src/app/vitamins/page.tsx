import VitaminsClient from "./vitaminsClient";

export default function VitaminsPage() {
  // Список витаминов клиент читает из справочной базы каталога (lib/details.ts)
  return <VitaminsClient />;
}
