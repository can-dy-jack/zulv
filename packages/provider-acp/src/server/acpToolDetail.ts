import type { ToolDetailInput } from "@zulv/provider-core/server/adapter";

type Outputs = ToolDetailInput["outputs"];
type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const SHELLS = new Set(["sh", "bash", "zsh", "fish", "pwsh", "powershell", "cmd", "cmd.exe"]);

/** `["bash", "-lc", "ls -la"]` 这种只看最后的脚本;别的 argv 用空格拼起来。 */
function argvCommand(argv: ReadonlyArray<unknown>): string | undefined {
  const parts = argv.filter((part): part is string => typeof part === "string");
  if (parts.length === 0) return undefined;
  const shell = parts[0]!.split("/").at(-1)!;
  if (SHELLS.has(shell) && parts.length >= 3 && /^-\w*c$|^\/c$/i.test(parts.at(-2)!))
    return parts.at(-1);
  return parts.join(" ");
}

function commandOf(rawInput: unknown): string | undefined {
  if (typeof rawInput === "string") return rawInput;
  if (!isRecord(rawInput)) return undefined;
  const command = rawInput["command"] ?? rawInput["cmd"];
  if (typeof command === "string") return command;
  return Array.isArray(command) ? argvCommand(command) : undefined;
}

/** ACP 的 `rawInput` → 详情里的输入:有命令就是命令行,否则是参数的 JSON。 */
export function acpToolInput(rawInput: unknown): string | undefined {
  const command = commandOf(rawInput);
  if (command !== undefined) return command;
  if (!isRecord(rawInput) || Object.keys(rawInput).length === 0) return undefined;
  return JSON.stringify(rawInput, null, 2);
}

const OUTPUT_KEYS = ["formatted_output", "aggregated_output", "output", "stdout", "result", "text"];

/** `rawOutput` 里的文字:常见的输出字段,外加 stderr;都没有就是整个 JSON。 */
function rawOutputText(rawOutput: unknown): string | undefined {
  if (typeof rawOutput === "string") return rawOutput;
  if (Array.isArray(rawOutput)) {
    const texts = rawOutput.flatMap((part) =>
      isRecord(part) && typeof part["text"] === "string" ? [part["text"]] : [],
    );
    if (texts.length > 0) return texts.join("\n");
  }
  if (!isRecord(rawOutput) || Object.keys(rawOutput).length === 0) return undefined;
  const main = OUTPUT_KEYS.map((key) => rawOutput[key]).find(
    (value): value is string => typeof value === "string",
  );
  const stderr = typeof rawOutput["stderr"] === "string" ? rawOutput["stderr"] : "";
  if (main !== undefined || stderr !== "")
    return [main ?? "", stderr].filter((part) => part !== "").join("\n");
  return JSON.stringify(rawOutput, null, 2);
}

/**
 * ACP 工具调用的 `content`(文字块、diff)→ 详情里的输出。`content` 里没有文字也没有 diff 时,
 * 退回 `rawOutput`(很多 agent 把命令输出只放在这里)。`terminal` 内容块不处理:我们没有声明终端能力。
 */
export function acpToolOutputs(content: unknown, rawOutput: unknown): Outputs {
  const outputs: Array<Outputs[number]> = [];
  for (const entry of Array.isArray(content) ? content : []) {
    if (!isRecord(entry)) continue;
    if (entry["type"] === "diff" && typeof entry["path"] === "string") {
      const newText = typeof entry["newText"] === "string" ? entry["newText"] : "";
      const oldText = typeof entry["oldText"] === "string" ? entry["oldText"] : null;
      outputs.push({ type: "diff", path: entry["path"], oldText, newText });
    } else if (entry["type"] === "content" && isRecord(entry["content"])) {
      const block = entry["content"];
      if (block["type"] === "text" && typeof block["text"] === "string")
        outputs.push({ type: "text", text: block["text"] });
    }
  }
  if (outputs.length === 0) {
    const text = rawOutputText(rawOutput);
    if (text !== undefined) outputs.push({ type: "text", text });
  }
  return outputs;
}

/** 这个工具调用目前的全部详情;什么都没有时是 undefined。 */
export function acpToolDetail(parts: {
  readonly rawInput?: unknown;
  readonly content?: unknown;
  readonly rawOutput?: unknown;
}): ToolDetailInput | undefined {
  const outputs = acpToolOutputs(parts.content, parts.rawOutput);
  // 有 diff 时参数 JSON 只是重复(改文件的参数里就是新旧内容),只留命令
  const input = outputs.some((output) => output.type === "diff")
    ? commandOf(parts.rawInput)
    : acpToolInput(parts.rawInput);
  if (input === undefined && outputs.length === 0) return undefined;
  return { ...(input === undefined ? {} : { input }), outputs };
}
