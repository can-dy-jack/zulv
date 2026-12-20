/** 思考强度滑块的单个档位定义(与 AgentModel.capabilities.thinkingLevels 对齐)。 */
export interface EffortOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
}

/** 可按 Provider 分别指定的思考强度控件风格。 */
export type EffortSliderVariant =
  | "capsulePill"
  | "nebulaDrift"
  | "starStream"
  | "pixelMatrix"
  | "cutCrystal"
  | "vernierDial"
  | "tactileRail"
  | "equalizer"
  | "plasmaBar"
  | "orbitalArc"
  | "verticalFader"
  | "plainList"
  | "stardustOrb";

export interface EffortSliderProps {
  readonly options: ReadonlyArray<EffortOption>;
  readonly value: string;
  readonly onChange: (id: string) => void;
  readonly disabled?: boolean;
  /** 可选强调色(如 Agent 品牌色);不传则跟随当前主题的 --accent。 */
  readonly accentColor?: string | undefined;
  /** 紧凑模式(用于放进模型选择器右侧窄栏)。 */
  readonly compact?: boolean;
  readonly ariaLabel?: string;
}

export interface EffortVariantMeta {
  readonly id: EffortSliderVariant;
  /** 控件方向:决定预览卡片和模型选择器窄栏中的排布。 */
  readonly orientation: "horizontal" | "vertical";
  /** 推荐搭配的示例品牌 key(仅作设计参考,对应 providerBrand.ts)。 */
  readonly suggestedBrand: string;
}

/** 所有已设计的思考强度控件清单(文案按 id 从 i18n 读取)。 */
export const EFFORT_VARIANTS: ReadonlyArray<EffortVariantMeta> = [
  { id: "capsulePill", orientation: "horizontal", suggestedBrand: "claude" },
  { id: "nebulaDrift", orientation: "horizontal", suggestedBrand: "codex" },
  { id: "starStream", orientation: "horizontal", suggestedBrand: "codex" },
  { id: "pixelMatrix", orientation: "horizontal", suggestedBrand: "claude" },
  { id: "cutCrystal", orientation: "horizontal", suggestedBrand: "antigravity" },
  { id: "vernierDial", orientation: "horizontal", suggestedBrand: "openai" },
  { id: "tactileRail", orientation: "horizontal", suggestedBrand: "cursor" },
  { id: "equalizer", orientation: "horizontal", suggestedBrand: "gemini" },
  { id: "plasmaBar", orientation: "horizontal", suggestedBrand: "deepseek" },
  { id: "orbitalArc", orientation: "horizontal", suggestedBrand: "grok" },
  { id: "verticalFader", orientation: "vertical", suggestedBrand: "kiro" },
  { id: "plainList", orientation: "vertical", suggestedBrand: "default" },
  { id: "stardustOrb", orientation: "horizontal", suggestedBrand: "openai" },
] as const;
