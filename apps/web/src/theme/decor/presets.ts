import type { DecorPreset } from "./types.ts";

/**
 * 内置装饰预设,顺序即设置里的显示顺序。新增一套:在这里加一项(粒子 + 摆件)、
 * 在 `art.tsx` 登记要用的插画、在三份 i18n 的 `appearance.decor.presets` 加名字。
 * 摆件的红绿金蓝取自当前主题的 accent / success / warning / link,所以任何主题上都协调。
 */
export const DECOR_PRESETS: readonly DecorPreset[] = [
  {
    id: "christmas",
    decor: {
      particles: {
        shape: "flake",
        color: { dark: "#ffffff", light: "#8aa6c4" },
        count: 150,
        size: [0.9, 4],
        speed: [22, 70],
        sway: 12,
        wind: 26,
        opacity: [0.35, 0.95],
      },
      ornaments: [
        { art: "light-string", slot: "window-top" },
        { art: "santa-hat", slot: "sidebar-header", rotate: 16 },
        { art: "christmas-tree", slot: "sidebar-footer" },
      ],
    },
  },
];

export const NO_DECOR = "none" as const;
