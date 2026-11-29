#!/usr/bin/env node
// scripts/strip-out-data.mjs (postbuild)
//
// После перехода на справочную SQLite-базу (public/assets/databases/catalogSQLite.db)
// приложение больше не читает JSON из public/data: productDetails, productInfo,
// productInfo-packed и topProducts.json — это только исходники для
// scripts/build-catalog-db.mjs. next export всё равно копирует public/ в out/,
// и без этого шага те же данные уехали бы в APK второй раз (десятки МБ).
//
// Удаляет out/data после `next build`, до `npx cap sync`.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.join(ROOT, "out", "data");

if (fs.existsSync(target)) {
  fs.rmSync(target, { recursive: true, force: true });
  console.log("✔ out/data удалена (данные каталога теперь в assets/databases/catalogSQLite.db)");
} else {
  console.log("out/data нет — нечего удалять");
}
