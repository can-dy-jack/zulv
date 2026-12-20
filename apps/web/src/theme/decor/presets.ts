import type { DecorPreset } from "./types.ts";

/**
 * 内置装饰预设,顺序即设置里的显示顺序。新增一套:在这里加一项(粒子 + 摆件)、
 * 在 `art.tsx` 登记要用的插画、在三份 i18n 的 `appearance.decor.presets` 加名字。
 * 各系装饰采用各自原生的空间构图:
 * - 圣诞:顶边彩灯串 + 侧栏按钮圣诞帽 + 侧栏圣诞树(颜色跟主题 token 走);
 * - 水墨:右上折枝墨竹寒梅 + 右下远山落款闲章 + 侧栏一簇疏篁 + 稀疏墨竹落叶;
 * - 春节(`new-year-*`、生肖限定):右侧竖挂宫灯/中国结/春条 + 右下祥云年画角景 + 侧栏单枚吉物(固定大红鎏金色)。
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
        count: 18,
        size: [2.4, 5],
        speed: [14, 36],
        sway: 20,
        wind: 14,
        opacity: [0.18, 0.46],
      },
      ornaments: [
        { art: "ink-branch", slot: "window-top-right" },
        { art: "ink-shanshui-corner", slot: "window-bottom-right" },
        { art: "ink-bamboo", slot: "sidebar-footer" },
      ],
    },
  },
  {
    id: "new-year-red",
    decor: {
      particles: {
        shape: "confetti",
        count: 52,
        size: [2.8, 5.8],
        speed: [32, 82],
        sway: 10,
        wind: 18,
        opacity: [0.65, 0.95],
      },
      ornaments: [
        { art: "hanging-lantern", slot: "window-side-right" },
        { art: "ny-vignette-red", slot: "window-bottom-right" },
        { art: "fu", slot: "sidebar-footer" },
      ],
    },
  },
  {
    id: "new-year-fortune",
    decor: {
      particles: {
        shape: "coin",
        count: 30,
        size: [2.4, 5],
        speed: [42, 108],
        sway: 6,
        wind: 14,
        opacity: [0.75, 0.98],
      },
      ornaments: [
        { art: "hanging-fortune", slot: "window-side-right" },
        { art: "ny-vignette-fortune", slot: "window-bottom-right" },
        { art: "ingot", slot: "sidebar-footer" },
      ],
    },
  },
  {
    id: "new-year-koi",
    decor: {
      particles: SNOW,
      ornaments: [
        { art: "hanging-palace-lantern", slot: "window-side-right" },
        { art: "ny-vignette-koi", slot: "window-bottom-right" },
        { art: "dumplings", slot: "sidebar-footer" },
      ],
    },
  },
  {
    id: "zodiac-2027",
    limited: { year: 2027 },
    decor: {
      particles: {
        shape: "petal",
        count: 46,
        size: [2.4, 4.8],
        speed: [20, 54],
        sway: 16,
        wind: 24,
        opacity: [0.58, 0.92],
      },
      ornaments: [
        { art: "hanging-couplet", slot: "window-side-right" },
        { art: "ny-vignette-goat", slot: "window-bottom-right" },
        { art: "chinese-knot", slot: "sidebar-footer" },
      ],
    },
  },
];

export const NO_DECOR = "none" as const;
