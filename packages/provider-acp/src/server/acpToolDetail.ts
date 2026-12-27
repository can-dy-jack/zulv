import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { sniffImageType } from "@zulv/contracts";
import type { ToolDetailInput } from "@zulv/provider-core/server/adapter";

type Outputs = ToolDetailInput["outputs"];
type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const SHELLS = new Set(["sh", "bash", "zsh", "fish", "pwsh", "powershell", "cmd"]);

/**
 * `["bash", "-lc", "ls -la"]` 这种只看最后的脚本;别的 argv 用空格拼起来。
 * Windows 上是 `C:\WINDOWS\...\powershell.exe -Command <脚本>`、`cmd.exe /c <命令>`:按反斜杠取文件名、去掉 `.exe`。
 */
function argvCommand(argv: ReadonlyArray<unknown>): string | undefined {
  const parts = argv.filter((part): part is string => typeof part === "string");
  if (parts.length === 0) return undefined;
  const shell = parts[0]!
    .split(/[\\/]/)
    .at(-1)!
    .toLowerCase()
    .replace(/\.exe$/, "");
  if (SHELLS.has(shell) && parts.length >= 3 && /^-\w*c$|^\/c$|^-command$/i.test(parts.at(-2)!))
    return parts.at(-1);
  return parts.join(" ");
}

function commandOf(rawInput: unknown): string | undefined {
  if (typeof rawInput === "string") return rawInput;
  if (!isRecord(rawInput)) return undefined;
  // Antigravity 的 run_command 叫 `CommandLine`
  const command = rawInput["command"] ?? rawInput["cmd"] ?? rawInput["CommandLine"];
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

const COMMAND_PREAMBLE = /^Command exited with code -?\d+\.\r?\n\r?\nCommand output:(?:\r?\n|$)/;

/**
 * Antigravity 的命令输出前面固定有一段 `Command exited with code N.\n\nCommand output:\n`(退出码另外在
 * `rawOutput.exit_code` 里报),终端输出的换行是 CRLF:去掉这段、换成 LF;只有这段(没输出)是 undefined。
 * 别的文字原样返回。
 */
export function cleanCommandText(text: string): string | undefined {
  if (!COMMAND_PREAMBLE.test(text)) return text;
  const output = text.replace(COMMAND_PREAMBLE, "").replace(/\r\n/g, "\n");
  return output === "" ? undefined : output;
}

/** `rawOutput` 里的文字:常见的输出字段,外加 stderr;只有退出码时没有;都没有就是整个 JSON。 */
function rawOutputText(rawOutput: unknown): string | undefined {
  const text = rawOutputRaw(rawOutput);
  return text === undefined ? undefined : cleanCommandText(text);
}

function rawOutputRaw(rawOutput: unknown): string | undefined {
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
export function acpToolOutputs(
  content: unknown,
  rawOutput: unknown,
  stream?: ToolStream,
  /** 改文件之前的内容(见 `readBeforeEdit`):diff 没给 `oldText` 时拿它当原内容。 */
  before?: string | null,
): Outputs {
  const outputs: Array<Outputs[number]> = [];
  const streamed = stream?.output;
  let placed = streamed === undefined;
  let images = false;
  for (const entry of Array.isArray(content) ? content : []) {
    if (!isRecord(entry)) continue;
    if (entry["type"] === "diff" && typeof entry["path"] === "string") {
      const newText = typeof entry["newText"] === "string" ? entry["newText"] : "";
      const given = typeof entry["oldText"] === "string" ? entry["oldText"] : null;
      // 和写进去的一样多半是写完才读到,分不清就还当新文件
      const oldText = given ?? (typeof before === "string" && before !== newText ? before : null);
      outputs.push({ type: "diff", path: entry["path"], oldText, newText });
    } else if (entry["type"] === "terminal" && !placed) {
      outputs.push({ type: "text", text: streamed! });
      placed = true;
    } else if (entry["type"] === "content" && isRecord(entry["content"])) {
      const block = entry["content"];
      if (block["type"] === "text" && typeof block["text"] === "string") {
        const text = cleanCommandText(block["text"]);
        if (text !== undefined) outputs.push({ type: "text", text });
      } else if (block["type"] === "image") images = true;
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
  readonly before?: string | null;
}): ToolDetailInput | undefined {
  const outputs = acpToolOutputs(parts.content, parts.rawOutput, parts.stream, parts.before);
  // 有 diff 时参数 JSON 只是重复(改文件的参数里就是新旧内容),只留命令
  const input = outputs.some((output) => output.type === "diff")
    ? commandOf(parts.rawInput)
    : acpToolInput(parts.rawInput);
  if (input === undefined && outputs.length === 0) return undefined;
  return { ...(input === undefined ? {} : { input }), outputs };
}

/** 改之前的文件超过这么大就不读(服务端对这么大的内容也不算 diff)。 */
const MAX_BEFORE_BYTES = 400 * 1024;

/** 工具调用 `locations` 里唯一的那个路径(相对的按 `cwd` 解析);没有或不止一个是 undefined。 */
export function singleLocation(locations: unknown, cwd: string): string | undefined {
  if (!Array.isArray(locations) || locations.length !== 1) return undefined;
  const entry: unknown = locations[0];
  const path = isRecord(entry) ? entry["path"] : undefined;
  if (typeof path !== "string" || path === "") return undefined;
  return isAbsolute(path) || cwd === "" ? path : resolve(cwd, path);
}

/**
 * 改文件之前的内容:有的 agent(Antigravity)给的 diff 只有 `newText`,覆盖已有文件、局部修改都画成了新文件。
 * 第一次看到改文件的工具调用时(执行之前)读一下;文件不存在、不是普通文件、太大或读不了是 null。
 */
export function readBeforeEdit(path: string | undefined): string | null {
  if (path === undefined || !isAbsolute(path)) return null;
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_BEFORE_BYTES) return null;
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** 给人看的路径:在工作目录里的写相对路径,在家目录里的写 `~/…`,其余写绝对路径。 */
function displayPath(path: string, cwd: string, home: string): string {
  if (cwd !== "") {
    const inside = relative(cwd, path);
    if (inside !== "" && !inside.startsWith("..") && !isAbsolute(inside)) return inside;
  }
  return home !== "" && path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
}

const UP_PATH = /(^|\s)((?:\.\.\/)+\S*)$/;

/**
 * Antigravity 的文件工具标题是 `File ../../../../tmp/x/hello.txt`(从别处算的相对路径),同一个调用的
 * 不同更新里还会变成 `File hello.txt`:标题末尾是 `../` 开头的路径、调用又只有一个位置时,换成这个位置
 * 给人看的路径。别的标题原样返回。
 */
export function acpToolTitle(
  title: string,
  location: string | undefined,
  cwd: string,
  home: string = homedir(),
): string {
  if (location === undefined || !UP_PATH.test(title)) return title;
  return title.replace(UP_PATH, (_, lead: string) => `${lead}${displayPath(location, cwd, home)}`);
}

/**
 * 工具结果里"图片已生成、落在某路径"的路径(grok 2.0.25 录制的线格式:GenerateImage 完成更新的
 * `rawOutput` 就是 `{"type":"ImageGen","path":…,"filename":…}`这样的对象,`content` 反而没有——
 * 它自己的 TUI 读文件展示,ACP 客户端什么都看不到,见 `AcpAdapterOptions.imageFileResults`)。
 * `rawOutput` 是结构化对象直接读;content 里的 JSON 文本块(包装 `{type:"content",content:{…}}`
 * 和直接两种 ContentBlock 形状)也认,防治以后走那条路。没有命中的返回空数组。
 */
export function toolImageFilePaths(content: unknown, rawOutput?: unknown): string[] {
  const paths: string[] = [];
  const push = (path: unknown) => {
    if (typeof path === "string" && path !== "" && !paths.includes(path)) paths.push(path);
  };
  if (isRecord(rawOutput) && rawOutput["type"] === "ImageGen") push(rawOutput["path"]);
  for (const entry of Array.isArray(content) ? content : []) {
    if (!isRecord(entry)) continue;
    const block =
      entry["type"] === "content" && isRecord(entry["content"])
        ? entry["content"]
        : entry["type"] === "text"
          ? entry
          : undefined;
    if (block === undefined || block["type"] !== "text" || typeof block["text"] !== "string")
      continue;
    const text = block["text"].trim();
    if (!text.startsWith("{")) continue;
    try {
      const parsed: unknown = JSON.parse(text);
      if (isRecord(parsed) && parsed["type"] === "ImageGen") push(parsed["path"]);
    } catch {
      // 普通文本块,不是 JSON,忽略
    }
  }
  return paths;
}

/** 落盘图片的字节上限(和服务端 `saveGenerated` 接受 agent 回传图片的 20MB 一致)。 */
const MAX_IMAGE_FILE_BYTES = 20 * 1024 * 1024;

/**
 * 把工具结果里落盘的图片文件读成 `item.image` 要的 base64。安全闸:路径必须是绝对路径,解析符号链接后
 * 必须在 `roots` 某一个目录内(调用方给会话 cwd 和 agent 自己的目录,防 agent 诱导读任意文件),
 * 是普通文件、不超过上限、文件头是认得的图片;任何一关过不去都返回 null(调用方静默跳过)。
 */
export function readImageFile(
  path: string,
  roots: ReadonlyArray<string>,
): { mimeType: string; data: string } | null {
  if (!isAbsolute(path)) return null;
  try {
    const resolved = realpathSync(path);
    const inside = roots.some((root) => {
      if (root === "") return false;
      try {
        const rel = relative(realpathSync(root), resolved);
        return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
      } catch {
        return false;
      }
    });
    if (!inside) return null;
    const stat = statSync(resolved);
    if (!stat.isFile() || stat.size > MAX_IMAGE_FILE_BYTES) return null;
    const body = readFileSync(resolved);
    const mimeType = sniffImageType(body);
    if (mimeType === null) return null;
    return { mimeType, data: body.toString("base64") };
  } catch {
    return null;
  }
}
