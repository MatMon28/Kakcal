---
name: kakcal-new-feature
description: >-
  Use when implementing a new Kakcal feature, tracker, modal, or page in source
  code to ensure storage/backup, performance, themes, i18n, and docs stay consistent.
---

# Kakcal New Feature Checklist

Route first via `docs/README.md` and `docs/file-map/README.md` (open only the matching doc and area file), then verify each item below:

1. **Reuse before building (features, components, hooks, utilities):**
   - Always check whether the requested feature, flow, UI pattern, or logic already exists elsewhere in the app.
   - If an existing feature or component covers part or all of the need, **reuse it**—and generalize/modify it (e.g. via props, options, or shared helpers) so it serves both the original and new use cases cleanly.
   - Whenever a new feature can reuse existing building blocks, do so by default—skip reuse only if there is a clearly better way to implement it or if the user prompt specifically requests a distinct/new implementation.
2. **Persistence & backup:** If adding a stored key, register it in `src/context/appStorage.ts` and wire it into `exportDataJson` / `importDataJson` (unless it is a `kcak_*` UI preference; see `docs/backup-update.md`).
3. **Performance:** Subscribe with narrow hooks (`useSettings`, `useJournalData`, `useNav`, `useNavActions`), keep collapsible bodies lazy (`LazyBody` / `DeferredBody`), and avoid forced layout reads inside `useLayoutEffect`.
4. **Themes (cross-style coherence — follow `docs/styles-guide.md#when-adding-a-new-feature-page-card-field-modal-or-control` across all 9 styles and 3 modes):**
   - Neutral cards/surfaces: use `.kc-themed-card` and tokens (`--bg`, `--surface`, `--inset`, `--border`, `--text`, `--muted`, `--on-text`).
   - Tinted cards/sections: reuse existing `data-*` hooks (`[data-tracker]`, `[data-library-section]`, `[data-stats-tone]`, `[data-period-card]`) or use `.kc-themed-card` + `data-kc-tone="diary|meals|recipes|planner|photo|foods|teal"` (with `data-kc-tone-ink` on header text/icons for Minimal).
   - Controls & badges: reuse `Modal` (with `onBack` & sticky `footer`), `Switch` / `SwitchVisual`, `SearchInput`, `SegmentedControl`, `MealSlotPicker`, `AmountStepper`, `CollapseArrow` / `CollapseBody`, `ConfirmDialog`, `[data-dock-action]`, `[data-settings-badge]`, `[data-settings-switch]`, `[data-range-switch]`, `[data-stat-pill]`, and `.pressable`. Never duplicate switches, search bars, or modals, always add `tabular-nums` on dynamic numbers, and never use raw Tailwind palette/arbitrary hex colour classes (`bg-slate-*`, `bg-[#...]`), hardcode `font-family`, or reorder `@import` lines in `src/index.css` or `journal.css`.
   - Ultra minimal (`settings.ultraMinimal`): tighten padding/gaps, collapse redundant labels/units to icons or short forms while preserving `sr-only` / `aria-label` / `title`, and keep units inside editable inputs (see `docs/styles-guide.md#ultra-minimal-mode-settingsultraminimal`).
5. **i18n:** Add both EN and IT strings in the matching `src/i18n/parts/*.ts` file (`it: typeof en` enforces parity), or create a small standalone `src/i18n/<feature>.ts` for a self-contained feature.
6. **Docs & verification:** Update the matching `docs/*.md` and `docs/file-map/*.md` rows, iterate with `npx vitest run tests/<file>` and `npm run typecheck`, run `npm run check` once at the end, and visually inspect UI changes (e.g. via Chrome DevTools) across the **canary matrix**: `Classic · Light`, `Classic · Dark`, `Glass · Light`, `Glass · Dark`, `Pop · Dark`, `Angular · Lite Dark`, `Minimal · Dark`, `Mono (Amber) · Dark`, `Material · Light`, plus **Ultra Minimal ON** in EN and IT.
