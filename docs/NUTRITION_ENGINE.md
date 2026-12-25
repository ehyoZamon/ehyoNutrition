# NutritionEngine

## Current architecture

The application is a Next.js 16 App Router client application packaged for Android with Capacitor.

- `src/app` and `src/components` are the presentation layer.
- `src/lib/diary.ts` persists a food log in local Capacitor SQLite. Each row stores a product id, grams, and date.
- `src/data/{en,ru}` is the localized product catalogue. The English product-detail files are the canonical numeric source because their units are machine-readable.
- `src/lib/nutritionDRI.ts` resolves an age/gender DRI bracket from the locally stored profile and normalizes source units to milligrams.
- `src/lib/dailyValue.ts` adapts an analysis result to the existing progress-ring view.

The old `src/lib/foodDiary.ts` addresses a `food_entries` table that is not created by the active schema and is not used by the current UI. The active intake repository is `diary.ts`.

## Domain relationship

```text
User ──► Requirements ──► Nutrient targets
                         ▲             │
Food ──► nutrients/100 g ┘             │
  ▲                                    ▼
Intake (food + grams + date) ──► Coverage ──► Nutrition gap ──► Recommendation
```

- **User**: local profile with birth date and gender.
- **Requirements**: DRI-derived nutrient targets for that user. Custom targets can use the same model later.
- **Food**: a catalog item with nutrient quantities per 100 g, normalized to mg (calories stay kcal).
- **Intake**: an immutable log row referencing a food and consumed grams.
- **Coverage**: a calculated consumed/target ratio for every tracked nutrient.
- **Nutrition gap**: a calculated shortfall where coverage is below 100%; no diagnosis is inferred.
- **Recommendation**: a ranked food/serving candidate that contributes to one or more current gaps.

`Coverage`, `NutritionGap`, and `NutritionRecommendation` are deliberately derived values, not database tables: they are invalidated whenever food data, a diary entry, or requirements change.

## Implementation plan and status

1. Define a platform-independent domain vocabulary and unit boundary. **Done** in `src/lib/nutritionEngine.ts`.
2. Translate product JSON and DRI records into that vocabulary at one adapter boundary. **Done** in `src/lib/nutritionEngineAdapter.ts`.
3. Aggregate intake into coverage and deterministically derive ordered gaps. **Done** with `analyzeNutrition`.
4. Rank candidate foods by their proportional contribution to severity-weighted gaps. **Done** with `recommendFoods` and `recommendForDiaryGaps`.
5. Route the existing daily-value screen through the engine without changing its view contract. **Done** in `src/lib/dailyValue.ts`.
6. Show today’s top three recommendations in the food diary and allow adding one through the existing quantity sheet. **Done** in `src/app/food-diary/foodDiaryClient.tsx`.
7. Add user-editable dietary constraints (allergies, exclusions, pregnancy/medical rules) only after product provenance and clinical rules are specified. **Future work**; this is intentionally not guessed from the current data.

## Use cases

`analyzeDiaryNutrition(entries, productMap, profile)` performs the complete analysis for a selected day.

`recommendForDiaryGaps(analysis, products)` loads candidate foods only when recommendations are requested, avoiding loading every product-details chunk during ordinary diary rendering.

All engine calculations are deterministic and use only data already present in the project. Results are informational nutrition planning output, not medical advice.
