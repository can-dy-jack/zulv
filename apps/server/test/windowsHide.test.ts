import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";

/**
 * Windows 上桌面版的服务端(和壳)没有控制台:spawn 控制台程序(git、cmd.exe、npm、agent……)
 * 不带 `windowsHide: true` 的话,每起一个进程桌面上就弹一个黑色的控制台窗口(git 状态每 30 秒刷一次,
 * agent 的窗口会一直挂着)。开发都在 macOS 上,看不出来,所以这里把所有起进程的地方扫一遍。
 * 只在 macOS / Linux 上跑的也照样要求写上:对它们没有影响,规则简单才不会漏。
 */

const repo = resolve(import.meta.dirname, "../../..");
/** 会跑在服务端进程或桌面壳里的代码(含开发用的脚本)。 */
const ROOTS = ["apps/server/src", "apps/desktop/src", "packages", "scripts"];
const CHILD_PROCESS_FUNCTIONS = ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "fork"];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === "test") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx|mjs)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

/** 这个文件里 child_process 的函数在本地叫什么(含 `as` 改名和 `promisify(execFile)` 包出来的)。 */
function localNames(source: string): string[] {
  const names = new Set<string>();
  for (const match of source.matchAll(
    /import\s*\{([^}]*)\}\s*from\s*["'](?:node:)?child_process["']/g,
  ))
    for (const part of match[1]!.split(",")) {
      const [imported, local] = part
        .replace(/\btype\b/, "")
        .trim()
        .split(/\s+as\s+/);
      if (imported !== undefined && CHILD_PROCESS_FUNCTIONS.includes(imported))
        names.add((local ?? imported).trim());
    }
  for (const match of source.matchAll(/const\s+(\w+)\s*=\s*promisify\((\w+)\)/g))
    if (names.has(match[2]!)) names.add(match[1]!);
  return [...names];
}

/** 从 `(` 开始到配对的 `)` 为止的文字(跳过字符串里的括号)。 */
function callText(source: string, open: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index]!;
    if (quote !== null) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")" && --depth === 0) return source.slice(open, index + 1);
  }
  return source.slice(open);
}

describe("spawning on Windows", () => {
  it("every child process is started with windowsHide", () => {
    const missing: string[] = [];
    for (const root of ROOTS)
      for (const file of sourceFiles(join(repo, root))) {
        const source = readFileSync(file, "utf8");
        for (const name of localNames(source))
          for (const match of source.matchAll(new RegExp(`(?<![\\w.$])${name}\\(`, "g"))) {
            const text = callText(source, match.index + name.length);
            if (!text.includes("windowsHide")) {
              const line = source.slice(0, match.index).split("\n").length;
              missing.push(`${relative(repo, file)}:${line} ${name}(`);
            }
          }
      }
    expect(missing).toEqual([]);
  });
});
