import type { DecorPreset } from "./types.ts";

/**
 * 内置装饰预设,顺序即设置里的显示顺序。新增一套:在这里加一项(粒子 + 摆件)、
 * 在 `art.tsx` 登记要用的插画、在三份 i18n 的 `appearance.decor.presets` 加名字。
 * 圣诞摆件的红绿金蓝取自当前主题的 accent / success / warning / link,所以任何主题上都协调;
 * 春节(`new-year-*`、生肖限定)的大红和金是固定色,不跟强调色走。
 * 生肖限定款带 `limited.year`:每年新出一款,往年的保留。
 */
const SNOW = {
  shape: "flake",
  color: { dark: "#ffffff", light: "#8aa6c4" },
  count: 150,
  size: [0.9, 4],
  speed: [22, 70],
  sway: 12,
  wind: 26,
  opacity: [0.35, 0.95],
} as const;

export const DECOR_PRESETS: readonly DecorPreset[] = [
  {
    id: "christmas",
    decor: {
      particles: SNOW,
      ornaments: [
        { art: "light-string", slot: "window-top" },
        { art: "santa-hat", slot: "sidebar-header", rotate: 16 },
        { art: "christmas-tree", slot: "sidebar-footer" },
      ],
    },
  },
  {
    id: "ink-wash",
    decor: {
      particles: {
        shape: "bamboo-leaf",
        color: { light: "#2c3534", dark: "#b6c2bc" },
        count: 28,
        size: [2.4, 5.2],
        speed: [16, 42],
        sway: 18,
        wind: 18,
        opacity: [0.22, 0.58],
      },
      ornaments: [
        { art: "ink-mountains", slot: "window-top" },
        { art: "ink-seal", slot: "sidebar-header", rotate: -6 },
        { art: "ink-bamboo", slot: "sidebar-footer" },
        { art: "ink-peak", slot: "sidebar-footer" },
      ],
    },
  },
  {
    id: "new-year-red",
    decor: {
      particles: {
        shape: "confetti",
        count: 70,
        size: [3, 6.5],
        speed: [35, 90],
        sway: 10,
        wind: 20,
        opacity: [0.7, 1],
      },
      ornaments: [
        { art: "lantern-string", slot: "window-top" },
        { art: "fu", slot: "sidebar-header", rotate: 14 },
        { art: "chinese-knot", slot: "sidebar-footer" },
        { art: "firecrackers", slot: "sidebar-footer" },
      ],
    },
  },
  {
    id: "new-year-fortune",
    decor: {
      particles: {
        shape: "coin",
        count: 36,
        size: [2.4, 5.2],
        speed: [45, 120],
        sway: 6,
        wind: 14,
        opacity: [0.8, 1],
      },
      ornaments: [
        { art: "pendant-string", slot: "window-top" },
        { art: "ingot", slot: "sidebar-header", rotate: 8 },
        { art: "coins", slot: "sidebar-footer" },
        { art: "money-bag", slot: "sidebar-footer" },
      ],
    },
  },
  {
    id: "new-year-koi",
    decor: {
      particles: SNOW,
      ornaments: [
        { art: "palace-lantern-string", slot: "window-top" },
        { art: "fu", slot: "sidebar-header", rotate: 14 },
        { art: "dumplings", slot: "sidebar-footer" },
        { art: "koi", slot: "sidebar-footer" },
      ],
    },
  },
  {
    id: "zodiac-2027",
    limited: { year: 2027 },
    decor: {
      particles: {
        shape: "petal",
        count: 55,
        size: [2.4, 5],
        speed: [22, 60],
        sway: 16,
        wind: 28,
        opacity: [0.6, 0.95],
      },
      ornaments: [
        { art: "lantern-string", slot: "window-top" },
        { art: "fu", slot: "sidebar-header", rotate: 14 },
        { art: "couplet", slot: "sidebar-footer" },
        { art: "goat", slot: "sidebar-footer" },
      ],
    },
  },
];

export const NO_DECOR = "none" as const;
