/**
 * 主题装饰:颜色之外的"皮肤"部分(飘落粒子、摆件)。主题用纯数据声明,渲染在 `ThemeDecor` / `DecorSlot`。
 * 所有字段都是可序列化的数据,不引用组件,所以以后做成可导入的主题也不用改结构。
 */

/** 摆件的位置。新增位置 = 这里加一项 + 在对应界面放一个 `<DecorSlot slot="…" />` + `DecorSlot.module.css` 里写它的布局。 */
export const DECOR_SLOTS = ["window-top", "sidebar-header", "sidebar-footer"] as const;
export type DecorSlotName = (typeof DECOR_SLOTS)[number];

/** 飘落的粒子(雪花、花瓣、落叶都是同一套:下落 + 左右摆动)。 */
export interface ParticleDecor {
  /** dot 是圆点,flake 是小个的圆点 + 大个的六瓣雪花。 */
  readonly shape: "dot" | "flake";
  /** canvas 读不了 CSS 变量,所以这里写具体颜色。 */
  readonly color: string;
  /** 1920×1080 视口下的粒子数,其他尺寸按面积缩放(最少 30%)。 */
  readonly count: number;
  /** 半径范围,px。 */
  readonly size: readonly [number, number];
  /** 下落速度范围,px/s;越大的粒子越近,按大小在范围内取值。 */
  readonly speed: readonly [number, number];
  /** 左右摆动的幅度,px。 */
  readonly sway: number;
  /** 不透明度范围。 */
  readonly opacity: readonly [number, number];
}

/** 一个摆件:`art` 是 `art.tsx` 里注册的插画 id(不认识的 id 不渲染),颜色取当前主题的 token。 */
export interface OrnamentDecor {
  readonly art: string;
  readonly slot: DecorSlotName;
  /** 高度,px;不写用插画自己的默认值。 */
  readonly size?: number;
  /** 顺时针旋转角度。 */
  readonly rotate?: number;
}

export interface ThemeDecor {
  readonly particles?: ParticleDecor;
  readonly ornaments?: readonly OrnamentDecor[];
}
