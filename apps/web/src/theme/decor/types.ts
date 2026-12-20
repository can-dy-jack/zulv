import type { ColorScheme } from "../tokens.ts";

/**
 * 装饰:和配色主题无关、可叠加在任何主题上的"皮肤"(飘落粒子、摆件),用纯数据声明,渲染在 `ThemeDecor` / `DecorSlot`。
 * 装饰预设(圣诞、春节……)登记在 `presets.ts`,用户在「设置 → 外观」里单独选,和浅色/深色主题互不影响。
 * 所有字段都是可序列化的数据,不引用组件;颜色要么明暗各写一份,要么取当前主题的 token。
 */

/** 摆件的位置。新增位置 = 这里加一项 + 在对应界面放一个 `<DecorSlot slot="…" />` + `DecorSlot.module.css` 里写它的布局。 */
export const DECOR_SLOTS = [
  "window-top",
  "window-top-right",
  "window-side-right",
  "window-bottom-right",
  "sidebar-header",
  "sidebar-footer",
] as const;
export type DecorSlotName = (typeof DECOR_SLOTS)[number];

/** 飘落的粒子(雪花、花瓣、落叶都是同一套:下落 + 左右摆动)。 */
export interface ParticleDecor {
  /**
   * dot 是柔边圆点;flake 按景深分三层:远处小雪点、中景六角雪花(自转)、近景失焦的大光斑;
   * bamboo-leaf 是水墨竹叶(明暗自适应墨色,轻盈翻转);
   * confetti 红金纸屑、coin 金币、petal 红梅花瓣:这三种翻着跟头往下落,颜色是精灵自带的固定色。
   */
  readonly shape: "dot" | "flake" | "confetti" | "coin" | "petal" | "bamboo-leaf";
  /** dot / flake / bamboo-leaf 必填:canvas 读不了 CSS 变量,所以写具体颜色;明暗主题各一份。其余形状不看。 */
  readonly color?: Readonly<Record<ColorScheme, string>>;
  /** 1920×1080 视口下的粒子数,其他尺寸按面积缩放(最少 30%)。 */
  readonly count: number;
  /** 景深半径范围,px;大的是近景,实际绘制尺寸还会按类型放大。 */
  readonly size: readonly [number, number];
  /** 下落速度范围,px/s;越大的粒子越近,按大小在范围内取值。 */
  readonly speed: readonly [number, number];
  /** 左右摆动的幅度,px。 */
  readonly sway: number;
  /** 阵风的最大风速,px/s;风时强时弱、会反向,近处的粒子被吹得更远。不写没有风。 */
  readonly wind?: number;
  /** 不透明度范围。 */
  readonly opacity: readonly [number, number];
}

/** 一个摆件:`art` 是 `art.tsx` 里注册的插画 id(不认识的 id 不渲染)。颜色由插画自己定:圣诞的取当前主题的 token,春节的是固定的大红金。 */
export interface OrnamentDecor {
  readonly art: string;
  readonly slot: DecorSlotName;
  /** 高度,px;不写用插画自己的默认值。 */
  readonly size?: number;
  /** 顺时针旋转角度。 */
  readonly rotate?: number;
}

export interface DecorDefinition {
  readonly particles?: ParticleDecor;
  readonly ornaments?: readonly OrnamentDecor[];
}

/** 装饰预设的 id;新增一套要加在这里,i18n 的 `appearance.decor.presets.<id>` 缺了类型检查会报错。 */
export type DecorPresetId =
  | "christmas"
  | "ink-wash"
  | "new-year-red"
  | "new-year-fortune"
  | "new-year-koi"
  | "zodiac-2027";

/** 一个可选的装饰预设:`id` 存进偏好。 */
export interface DecorPreset {
  readonly id: DecorPresetId;
  /** 生肖年限定款:选择器里带"某年限定"的标记。新的一年出新款,旧的照常保留。 */
  readonly limited?: { readonly year: number };
  readonly decor: DecorDefinition;
}
