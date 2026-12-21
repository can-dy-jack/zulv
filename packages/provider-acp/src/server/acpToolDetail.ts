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
const EXIT_KEYS = ["exit_code", "exitCode"];

/** `rawOutput` 里的文字:常见的输出字段,外加 stderr;只有退出码时没有;都没有就是整个 JSON。 */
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
  if (Object.keys(rawOutput).every((key) => EXIT_KEYS.includes(key))) return undefined;
  return JSON.stringify(rawOutput, null, 2);
}

/** `rawOutput` 里的退出码(codex-acp 给非终端命令的是 `{ exit_code }`)。 */
function rawExitCode(rawOutput: unknown): number | undefined {
  if (!isRecord(rawOutput)) return undefined;
  const code = EXIT_KEYS.map((key) => rawOutput[key]).find((value) => typeof value === "number");
  return typeof code === "number" ? code : undefined;
}

/**
 * agent 在工具调用的 `_meta` 里分块发的东西(codex-acp 对没声明终端的客户端就这么发):命令输出
 * `terminal_output_delta`(Zed 的写法是 `terminal_output`)每块接在后面,退出码 `terminal_exit.exit_code`,
 * MCP 工具的进度 `mcp_output_delta` 每条一行。
 */
export interface ToolStream {
  readonly output?: string;
  readonly exitCode?: number | null;
  readonly progress?: string;
}

/** 攒的命令输出最多留这么多(开头一段 + 结尾),免得长时间跑的命令把内存吃满;详情存储时还会再截。 */
const MAX_STREAM_CHARS = 256_000;
const STREAM_HEAD_CHARS = 16_000;

function appendCapped(previous: string | undefined, chunk: string): string {
  const text = (previous ?? "") + chunk;
  if (text.length <= MAX_STREAM_CHARS) return text;
  return `${text.slice(0, STREAM_HEAD_CHARS)}\n…\n${text.slice(text.length - (MAX_STREAM_CHARS - STREAM_HEAD_CHARS))}`;
}

const chunkOf = (value: unknown): string | undefined =>
  isRecord(value) && typeof value["data"] === "string" && value["data"] !== ""
    ? value["data"]
    : undefined;

/** 把一次更新的 `_meta` 并进之前攒的;什么都没有就原样返回。 */
export function mergeToolStream(
  previous: ToolStream | undefined,
  meta: unknown,
): ToolStream | undefined {
  if (!isRecord(meta)) return previous;
  let next = previous;
  const output = chunkOf(meta["terminal_output_delta"]) ?? chunkOf(meta["terminal_output"]);
  if (output !== undefined) next = { ...next, output: appendCapped(next?.output, output) };
  const exit = meta["terminal_exit"];
  if (isRecord(exit) && (typeof exit["exit_code"] === "number" || exit["exit_code"] === null))
    next = { ...next, exitCode: exit["exit_code"] };
  const progress = chunkOf(meta["mcp_output_delta"])?.trim();
  if (progress !== undefined && progress !== "")
    next = {
      ...next,
      progress: appendCapped(
        next?.progress === undefined ? undefined : `${next.progress}\n`,
        progress,
      ),
    };
  return next;
}

/** 工具调用 `content` 里的图片(Codex 生成的图片就放在这里)。 */
export function acpToolImages(
  content: unknown,
): ReadonlyArray<{ readonly mimeType: string; readonly data: string }> {
  const images: Array<{ readonly mimeType: string; readonly data: string }> = [];
  for (const entry of Array.isArray(content) ? content : []) {
    if (!isRecord(entry) || entry["type"] !== "content" || !isRecord(entry["content"])) continue;
    const block = entry["content"];
    if (
      block["type"] === "image" &&
      typeof block["data"] === "string" &&
      block["data"] !== "" &&
      typeof block["mimeType"] === "string"
    )
      images.push({ mimeType: block["mimeType"], data: block["data"] });
  }
  return images;
}

/**
 * ACP 工具调用的 `content`(文字块、diff)→ 详情里的输出。`_meta` 里攒的命令输出放在 `terminal` 内容块的位置,
 * 没有这个块就接在最后;非 0 的退出码另起一行。`content` 里什么都没有(图片也没有)时退回 `rawOutput`
 * (很多 agent 把命令输出只放在这里),再没有才用 MCP 的进度。
 */
export function acpToolOutputs(content: unknown, rawOutput: unknown, stream?: ToolStream): Outputs {
  const outputs: Array<Outputs[number]> = [];
  const streamed = stream?.output;
  let placed = streamed === undefined;
  let images = false;
  for (const entry of Array.isArray(content) ? content : []) {
    if (!isRecord(entry)) continue;
    if (entry["type"] === "diff" && typeof entry["path"] === "string") {
      const newText = typeof entry["newText"] === "string" ? entry["newText"] : "";
      const oldText = typeof entry["oldText"] === "string" ? entry["oldText"] : null;
      outputs.push({ type: "diff", path: entry["path"], oldText, newText });
    } else if (entry["type"] === "terminal" && !placed) {
      outputs.push({ type: "text", text: streamed! });
      placed = true;
    } else if (entry["type"] === "content" && isRecord(entry["content"])) {
      const block = entry["content"];
      if (block["type"] === "text" && typeof block["text"] === "string")
        outputs.push({ type: "text", text: block["text"] });
      else if (block["type"] === "image") images = true;
    }
  }
  if (!placed) outputs.push({ type: "text", text: streamed! });
  if (outputs.length === 0 && !images) {
    const text = rawOutputText(rawOutput) ?? stream?.progress;
    if (text !== undefined) outputs.push({ type: "text", text });
  }
  const exitCode = stream?.exitCode ?? rawExitCode(rawOutput);
  if (typeof exitCode === "number" && exitCode !== 0)
    outputs.push({ type: "text", text: `Exit code: ${exitCode}` });
  return outputs;
}

/** 这个工具调用目前的全部详情;什么都没有时是 undefined。 */
export function acpToolDetail(parts: {
  readonly rawInput?: unknown;
  readonly content?: unknown;
  readonly rawOutput?: unknown;
  readonly stream?: ToolStream;
}): ToolDetailInput | undefined {
  const outputs = acpToolOutputs(parts.content, parts.rawOutput, parts.stream);
  // 有 diff 时参数 JSON 只是重复(改文件的参数里就是新旧内容),只留命令
  const input = outputs.some((output) => output.type === "diff")
    ? commandOf(parts.rawInput)
    : acpToolInput(parts.rawInput);
  if (input === undefined && outputs.length === 0) return undefined;
  return { ...(input === undefined ? {} : { input }), outputs };
}
