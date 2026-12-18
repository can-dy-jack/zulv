import { useSyncExternalStore } from "react";
import { createThemeController, type ThemeState } from "./controller.ts";
import { createFontController, type FontPreference } from "./fonts.ts";

export const themeController = createThemeController({
  storage: localStorage,
  document,
  media: matchMedia("(prefers-color-scheme: dark)"),
});

export const fontController = createFontController({ storage: localStorage, document });

const subscribe = (listener: () => void) => themeController.store.subscribe(listener);
const getSnapshot = () => themeController.store.getState();

export function useTheme(): ThemeState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const subscribeFonts = (listener: () => void) => fontController.store.subscribe(listener);
const getFonts = () => fontController.store.getState();

export function useFonts(): FontPreference {
  return useSyncExternalStore(subscribeFonts, getFonts, getFonts);
}

export { ACCENT_PRESETS } from "./accent.ts";
export type { ThemeMode, ThemePreference, ThemeState } from "./controller.ts";
export type { ColorScheme, ThemeDefinition, ThemeInput, TerminalPalette } from "./tokens.ts";
export {
  codeFontSizePx,
  cssFontStack,
  FONT_SIZE_DELTA,
  FONT_SIZE_STEPS,
  interfaceFontSizePx,
  parseFontFamilies,
  terminalFontSize,
} from "./fonts.ts";
export type { FontPreference, FontSizeStep } from "./fonts.ts";
