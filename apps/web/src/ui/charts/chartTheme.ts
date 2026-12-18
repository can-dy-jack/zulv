import { useReducedMotion } from "motion/react";
import { useFonts, useTheme } from "../../theme/index.ts";
import { MOTION_DURATION } from "../Motion.tsx";

export function useChartTheme() {
  const { tokens, colorScheme } = useTheme().resolved;
  useFonts();
  const reduced = useReducedMotion();
  const style = getComputedStyle(document.body);
  const fontFamily = style.fontFamily;
  const fontSize = parseFloat(style.getPropertyValue("--font-size-sm"));
  return {
    tokens,
    base: {
      darkMode: colorScheme === "dark",
      textStyle: { fontFamily, fontSize, color: tokens["text-1"] },
      animation: !reduced,
      animationDuration: MOTION_DURATION.slow * 1000,
      animationDurationUpdate: MOTION_DURATION.base * 1000,
    },
    axisLabel: {
      fontFamily,
      fontSize: parseFloat(style.getPropertyValue("--font-size-xs")),
      color: tokens["text-3"],
      hideOverlap: true,
    },
    tooltip: {
      renderMode: "richText" as const,
      confine: true,
      transitionDuration: 0,
      backgroundColor: tokens["bg-overlay"],
      borderColor: tokens.border,
      borderWidth: 1,
      borderRadius: parseFloat(tokens["radius-md"]),
      padding: 9,
      textStyle: { fontFamily, fontSize, color: tokens["text-1"], lineHeight: fontSize + 6 },
    },
  };
}
