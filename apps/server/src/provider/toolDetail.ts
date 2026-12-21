import type { ToolDetail, ToolDetailBlock } from "@zulv/contracts";
import type { ToolDetailInput } from "@zulv/provider-core/server/adapter";

/** 一段输出最多留这么多字符:超了留开头一小段和结尾一大段(命令输出要看的多在结尾)。 */
export const MAX_TEXT_CHARS = 64_000;
const TEXT_HEAD_CHARS = 8_000;
/** 命令行 / 参数 JSON 最多这么长。 */
const MAX_INPUT_CHARS = 8_000;
/** 新旧内容加起来超过这么多字符就不算 diff,只给行数。 */
const MAX_DIFF_SOURCE_CHARS = 400_000;
/** LCS 表最多这么多格(去掉相同的头尾之后);超了按"整段替换"算。 */
const MAX_LCS_CELLS = 4_000_000;
const MAX_PATCH_CHARS = 128_000;
const MAX_BLOCKS = 20;
const CONTEXT_LINES = 3;

const lines = (text: string): string[] => {
  if (text === "") return [];
  const list = text.split("\n");
  if (list.at(-1) === "") list.pop();
  return list;
};

type Op = { readonly kind: " " | "-" | "+"; readonly text: string };

/** 逐行的编辑序列:先去掉相同的头尾,中间用 LCS;太大就按整段替换。 */
function diffOps(before: string[], after: string[]): Op[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start])
    start += 1;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore -= 1;
    endAfter -= 1;
  }
  const a = before.slice(start, endBefore);
  const b = after.slice(start, endAfter);
  const middle: Op[] = [];
  if (a.length * b.length > MAX_LCS_CELLS) {
    for (const text of a) middle.push({ kind: "-", text });
    for (const text of b) middle.push({ kind: "+", text });
  } else {
    // lcs[i][j]:a[i..] 和 b[j..] 的最长公共子序列长度
    const width = b.length + 1;
    const lcs = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i -= 1)
      for (let j = b.length - 1; j >= 0; j -= 1)
        lcs[i * width + j] =
          a[i] === b[j]
            ? lcs[(i + 1) * width + j + 1]! + 1
            : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        middle.push({ kind: " ", text: a[i]! });
        i += 1;
        j += 1;
      } else if (lcs[(i + 1) * width + j]! >= lcs[i * width + j + 1]!) {
        middle.push({ kind: "-", text: a[i]! });
        i += 1;
      } else {
        middle.push({ kind: "+", text: b[j]! });
        j += 1;
      }
    }
    for (; i < a.length; i += 1) middle.push({ kind: "-", text: a[i]! });
    for (; j < b.length; j += 1) middle.push({ kind: "+", text: b[j]! });
  }
  return [
    ...before.slice(0, start).map((text): Op => ({ kind: " ", text })),
    ...middle,
    ...before.slice(endBefore).map((text): Op => ({ kind: " ", text })),
  ];
}

/** 新旧文本的 unified diff(只有 hunk,每个改动前后各留 3 行上下文)和增删行数。 */
export function unifiedDiff(
  oldText: string | null,
  newText: string,
): { patch: string; additions: number; deletions: number; truncated: boolean } {
  const before = lines(oldText ?? "");
  const after = lines(newText);
  if ((oldText?.length ?? 0) + newText.length > MAX_DIFF_SOURCE_CHARS)
    return { patch: "", additions: after.length, deletions: before.length, truncated: true };
  const ops = diffOps(before, after);
  const additions = ops.filter((op) => op.kind === "+").length;
  const deletions = ops.filter((op) => op.kind === "-").length;
  // 每个改动行前后 CONTEXT_LINES 行内的上下文都要;相邻的合成一个 hunk
  const keep = new Uint8Array(ops.length);
  ops.forEach((op, index) => {
    if (op.kind === " ") return;
    for (
      let k = Math.max(0, index - CONTEXT_LINES);
      k <= Math.min(ops.length - 1, index + CONTEXT_LINES);
      k += 1
    )
      keep[k] = 1;
  });
  const out: string[] = [];
  let oldNo = 1;
  let newNo = 1;
  let index = 0;
  while (index < ops.length) {
    if (keep[index] === 0) {
      if (ops[index]!.kind !== "+") oldNo += 1;
      if (ops[index]!.kind !== "-") newNo += 1;
      index += 1;
      continue;
    }
    const hunk: string[] = [];
    const oldStart = oldNo;
    const newStart = newNo;
    for (; index < ops.length && keep[index] === 1; index += 1) {
      const op = ops[index]!;
      hunk.push(op.kind + op.text);
      if (op.kind !== "+") oldNo += 1;
      if (op.kind !== "-") newNo += 1;
    }
    const oldCount = oldNo - oldStart;
    const newCount = newNo - newStart;
    out.push(
      `@@ -${oldCount === 0 ? oldStart - 1 : oldStart},${oldCount} +${newCount === 0 ? newStart - 1 : newStart},${newCount} @@`,
      ...hunk,
    );
  }
  let patch = out.join("\n");
  let truncated = false;
  if (patch.length > MAX_PATCH_CHARS) {
    patch = patch.slice(0, patch.lastIndexOf("\n", MAX_PATCH_CHARS));
    truncated = true;
  }
  return { patch, additions, deletions, truncated };
}

/**
 * agent 给的 unified diff → 存下来的样子(和 `unifiedDiff` 一样只留 hunk):去掉 `---` / `+++` 等文件头,
 * 数增删行,太长就截断。
 */
export function agentPatch(patch: string): {
  patch: string;
  additions: number;
  deletions: number;
  truncated: boolean;
} {
  const all = patch.replace(/\r\n/g, "\n").split("\n");
  const start = all.findIndex((line) => line.startsWith("@@"));
  const hunks = start < 0 ? [] : all.slice(start);
  while (hunks.length > 0 && hunks.at(-1) === "") hunks.pop();
  const additions = hunks.filter((line) => line.startsWith("+")).length;
  const deletions = hunks.filter((line) => line.startsWith("-")).length;
  let text = hunks.join("\n");
  let truncated = false;
  if (text.length > MAX_PATCH_CHARS) {
    text = text.slice(0, text.lastIndexOf("\n", MAX_PATCH_CHARS));
    truncated = true;
  }
  return { patch: text, additions, deletions, truncated };
}

/** 去掉把整段输出包起来的一层代码围栏(有的 agent 把命令输出写成 ```console … ```)。 */
function unfence(text: string): string {
  const match = /^\s*(`{3,}|~{3,})[^\n`]*\n([\s\S]*?)\n?\1\s*$/.exec(text);
  return match === null ? text : match[2]!;
}

function clipText(text: string): { text: string; truncated?: true } {
  if (text.length <= MAX_TEXT_CHARS) return { text };
  const tail = MAX_TEXT_CHARS - TEXT_HEAD_CHARS;
  return {
    text: `${text.slice(0, TEXT_HEAD_CHARS)}\n…\n${text.slice(text.length - tail)}`,
    truncated: true,
  };
}

/** 适配器给的原始详情 → 存下来的详情:截断、算 diff。什么都没有时返回 null。 */
export function normalizeToolDetail(input: ToolDetailInput | undefined): ToolDetail | null {
  if (input === undefined) return null;
  const blocks: ToolDetailBlock[] = [];
  for (const output of input.outputs.slice(0, MAX_BLOCKS)) {
    if (output.type === "text") {
      const text = unfence(output.text).replace(/\s+$/, "");
      if (text !== "") blocks.push({ type: "text", ...clipText(text) });
    } else {
      const diff =
        output.type === "patch"
          ? agentPatch(output.patch)
          : unifiedDiff(output.oldText, output.newText);
      blocks.push({
        type: "diff",
        path: output.path,
        patch: diff.patch,
        additions: diff.additions,
        deletions: diff.deletions,
        ...(diff.truncated ? { truncated: true } : {}),
      });
    }
  }
  const command = input.input?.trim() ?? "";
  if (command === "" && blocks.length === 0) return null;
  return {
    ...(command === ""
      ? {}
      : {
          input:
            command.length > MAX_INPUT_CHARS ? `${command.slice(0, MAX_INPUT_CHARS)}…` : command,
        }),
    blocks,
  };
}

/** 随条目推送的摘要:有 diff 时带增删行数。 */
export function toolDetailSummary(detail: ToolDetail): { additions?: number; deletions?: number } {
  const diffs = detail.blocks.filter((block) => block.type === "diff");
  if (diffs.length === 0) return {};
  return {
    additions: diffs.reduce((sum, block) => sum + block.additions, 0),
    deletions: diffs.reduce((sum, block) => sum + block.deletions, 0),
  };
}
