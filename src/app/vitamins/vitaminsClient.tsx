"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { useTranslations, useLocale } from "next-intl";

import styles from "./vitamins.module.css";
import dynamic from "next/dynamic";
import { useIdlePreload } from "@/lib/idlePreload";

import BottomNav from "@/components/bottomNav/BottomNav";
import { loadVitamins, type VitaminItem } from "@/lib/details";

// Slug из ссылки вида "/vitamininfo/vitamin-c" -> "vitamin-c".
// Именно под такими ключами хранятся данные в vitaminDRI.json.
const getSlug = (link: string) => link.substring(link.lastIndexOf("/") + 1);

// Шторка норм DRI открывается по нажатию — код грузится отдельным чанком
// (заранее, в простое после отрисовки списка).
const loadVitaminDetailSheet = () => import("@/components/VitaminDetailSheet/VitaminDetailSheet");
const VitaminDetailSheet = dynamic(() => import("@/components/VitaminDetailSheet/VitaminDetailSheet"), {
  ssr: false,
});

const VitaminsClient = () => {
  const t = useTranslations("Vitamins"); // Используем пространство имен из локализации интерфейса
  const navBar=useTranslations("navBar");
  const locale = useLocale(); // Опознаем текущий язык ('ru' или 'en')

  useIdlePreload([loadVitaminDetailSheet]);

  const [search, setSearch] = useState("");
  const [vitamins, setVitamins] = useState<VitaminItem[]>([]);
  // false, пока список грузится из базы — чтобы не мигало «ничего не найдено»
  const [loaded, setLoaded] = useState(false);

  // slug of the vitamin whose DRI sheet is currently open, if any
  const [openedSlug, setOpenedSlug] = useState<string | null>(null);

  // Список для текущего языка (перечитывается, если язык изменился на лету)
  useEffect(() => {
    let cancelled = false;
    loadVitamins(locale)
      .then((list) => {
        if (!cancelled) setVitamins(list);
      })
      .catch((e) => console.error("Не удалось загрузить список витаминов:", e))
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [locale]);


  const filteredVitamins = useMemo(() => {
    const query = search.toLowerCase();

    return vitamins.filter(
      (vitamin) =>
        vitamin.name.toLowerCase().includes(query) ||
        vitamin.category.toLowerCase().includes(query) ||
        vitamin.benefit.toLowerCase().includes(query)
    );
  }, [vitamins, search]);

  const openedVitamin = openedSlug
    ? vitamins.find((v) => getSlug(v.link) === openedSlug)
    : null;

  return (
    <div className={styles["main-layout"]}>
      <div className={styles["search-container"]}>
        <div className={styles["search-bar"]}>
          <Image
            src="/search.svg"
            alt="search-icon"
            width={16}
            height={16}
            className={styles["search-icon"]}
          />

          <input
            type="text"
            placeholder={t("searchPlaceholder")} // Переводной плейсхолдер: например, "Поиск витаминов, минералов..."
            className={styles["search-input"]}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      <div className={styles["content-container"]}>
        <div className={styles["content"]}>
          {filteredVitamins.map((vitamin) => (
            <div className={styles["vitamin"]} key={vitamin.id}>
              <div
                className={styles["vitamin-img-container"]}
                role="button"
                tabIndex={0}
                onClick={() => setOpenedSlug(getSlug(vitamin.link))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setOpenedSlug(getSlug(vitamin.link));
                  }
                }}
              >
                <Image
                  src="/vitamins/molecule.svg"
                  alt="molecule"
                  width={42}
                  height={42}
                  className={styles["molecule"]}
                />
                <span dangerouslySetInnerHTML={{ __html: vitamin.image }} />
              </div>

              <div
                className={styles["vitamin-details"]}
                role="button"
                tabIndex={0}
                onClick={() => setOpenedSlug(getSlug(vitamin.link))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setOpenedSlug(getSlug(vitamin.link));
                  }
                }}
              >
                <div className={styles["vitamin-name"]}>
                  {vitamin.name}
                </div>

                <div className={styles["vitamin-daily-value"]}>
                  {t("dailyValue")}: {vitamin.dailyValue} {vitamin.unit}
                </div>
                <div className={styles["vitamin-benefit"]}>
                  {t("benefit")}: {vitamin.benefit}
                </div>
              </div>

            </div>
          ))}

          {loaded && filteredVitamins.length === 0 && (
            <div className={styles["empty-state"]}>
              <Image
                src="/nothing-found.svg"
                alt="nothing-found"
                width={48}
                height={48}
              />
              {t("nothingFound")}
            </div>
          )}
        </div>
      </div>

      <BottomNav/>

      {/* 🧾 Вкладка с дозировками (DRI) */}
      {openedVitamin && (
        <VitaminDetailSheet
          slug={getSlug(openedVitamin.link)}
          basicInfo={{ name: openedVitamin.name, image: openedVitamin.image }}
          onClose={() => setOpenedSlug(null)}
        />
      )}
    </div>
  );
};

export default VitaminsClient;
