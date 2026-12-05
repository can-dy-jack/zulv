import { useSyncExternalStore } from "react";
import { createThemeController, type ThemeState } from "./controller.ts";

export const themeController = createThemeController({
  storage: localStorage,
  document,
  media: matchMedia("(prefers-color-scheme: dark)"),
});

const subscribe = (listener: () => void) => themeController.store.subscribe(listener);
const getSnapshot = () => themeController.store.getState();

export function useTheme(): ThemeState {
  return useSyncExternalStore(subscribe, getSnapshot);
}

export { ACCENT_PRESETS } from "./accent.ts";
export type { ThemeMode, ThemePreference, ThemeState } from "./controller.ts";
export type { ColorScheme, ThemeDefinition, ThemeInput, TerminalPalette } from "./tokens.ts";
