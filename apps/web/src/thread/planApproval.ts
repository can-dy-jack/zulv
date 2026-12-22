import type { RuntimeMode, RuntimeRequestOption } from "@zulv/contracts";

const isReject = (option: RuntimeRequestOption) => option.kind.startsWith("reject");

/** 选项 id 或名字里认得出的权限档(Claude 的 `exit-plan-accept-edits`、Gemini 的 `autoEdit` 之类)。 */
const MODE_PATTERNS: Record<RuntimeMode, RegExp> = {
  "approval-required": /(?:^|[-_\s])default$|manual|\bask\b/i,
  "auto-accept-edits": /accept[-_\s]?edits|auto[-_\s]?edit/i,
  "smart-approve": /smart[-_\s]?approve/i,
  "full-access": /bypass|full[-_\s]?access|yolo|dont[-_\s]?ask/i,
};

/** "清空上下文再实施"会丢掉对话,不当默认项。 */
const clearsContext = (option: RuntimeRequestOption) =>
  /clear/i.test(option.optionId) || /clear context/i.test(option.name);

/**
 * 计划卡片默认选中的一项:和线程当前权限档对应的批准项;认不出就第一个不清空上下文的批准项,
 * 再没有就第一个批准项,都没有就第一项。
 */
export function planDefaultIndex(
  options: ReadonlyArray<RuntimeRequestOption>,
  runtimeMode: RuntimeMode,
): number {
  const allows = options
    .map((option, index) => ({ option, index }))
    .filter(({ option }) => !isReject(option));
  const keep = allows.filter(({ option }) => !clearsContext(option));
  const pattern = MODE_PATTERNS[runtimeMode];
  const matched = keep.find(
    ({ option }) => pattern.test(option.optionId) || pattern.test(option.name),
  );
  return matched?.index ?? keep[0]?.index ?? allows[0]?.index ?? 0;
}
