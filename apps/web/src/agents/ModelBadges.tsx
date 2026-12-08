import type { AgentModel } from "@zulv/contracts";
import { Brain, ImageIcon, ImagePlus } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import {
  contextSizeLabel,
  formatTokens,
  selectableContextWindows,
  selectableThinkingLevels,
  supportsImageInput,
  supportsImageOutput,
  thinkingLevelLabel,
} from "./modelInfo.ts";
import styles from "./ModelBadges.module.css";

type Translate = ReturnType<typeof useTranslation>["t"];

/** 一个模型已知的信息,逐行写出来(给悬停提示用);什么都不知道返回空数组。 */
export function describeModel(model: AgentModel | undefined, t: Translate): string[] {
  const caps = model?.capabilities;
  if (model === undefined || caps === undefined) return [];
  const levels = selectableThinkingLevels(model);
  const contextOptions = selectableContextWindows(model);
  const lines = [
    ...(contextOptions.length > 0
      ? [t("modelInfo.contextOptions", { value: contextOptions.map(formatTokens).join(" / ") })]
      : caps.contextWindow === undefined
        ? []
        : [t("modelInfo.context", { value: formatTokens(caps.contextWindow) })]),
    ...(caps.maxOutput === undefined
      ? []
      : [t("modelInfo.maxOutput", { value: formatTokens(caps.maxOutput) })]),
    ...(supportsImageInput(model) === "unknown"
      ? []
      : [
          supportsImageInput(model) === "yes"
            ? t("modelInfo.imageInput")
            : t("modelInfo.noImageInput"),
        ]),
    ...(supportsImageOutput(model) === "yes" ? [t("modelInfo.imageOutput")] : []),
    ...(levels.length > 0
      ? [
          t("modelInfo.thinkingLevels", {
            levels: levels.map((level) => thinkingLevelLabel(level, t)).join(" / "),
          }),
        ]
      : caps.thinkingLevels !== undefined
        ? [t("modelInfo.noThinking")]
        : []),
  ];
  return lines.length > 0 && model.capabilitiesEstimated === true
    ? [...lines, t("modelInfo.estimated")]
    : lines;
}

interface ModelBadgesProps {
  readonly model: AgentModel | undefined;
  /** 选择器里用:只留上下文和图片。 */
  readonly compact?: boolean;
}

/** 模型能力的小标签:上下文/最大输出、图片输入、生图、思考强度。不知道的不画;完整内容在悬停提示里。 */
export function ModelBadges({ model, compact = false }: ModelBadgesProps) {
  const { t } = useTranslation();
  const caps = model?.capabilities;
  if (model === undefined || caps === undefined) return null;
  const lines = describeModel(model, t);
  if (lines.length === 0) return null;
  const context = contextSizeLabel(model);
  const size =
    context === null
      ? null
      : compact || caps.maxOutput === undefined
        ? context
        : `${context} / ${formatTokens(caps.maxOutput)}`;
  return (
    <span
      className={styles.badges}
      data-estimated={model.capabilitiesEstimated === true || undefined}
      data-model-badges
      title={lines.join("\n")}
    >
      {size !== null && <span className={styles.size}>{size}</span>}
      {supportsImageInput(model) === "yes" && (
        <ImageIcon size={12} strokeWidth={1.75} data-badge="image-input" aria-hidden />
      )}
      {!compact && supportsImageOutput(model) === "yes" && (
        <ImagePlus size={12} strokeWidth={1.75} data-badge="image-output" aria-hidden />
      )}
      {!compact && selectableThinkingLevels(model).length > 0 && (
        <Brain size={12} strokeWidth={1.75} data-badge="thinking" aria-hidden />
      )}
    </span>
  );
}
