import { execFileSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative } from "node:path";
import { compareVersions, normalizeVersion } from "../src/agents/agentVersions.ts";
import {
  CLAUDE_PACKAGES,
  CODEX_PACKAGES,
  detectInstallSource,
  installedVersionFromFiles,
  planUpgrade,
  realPathOf,
  runUpgradePlan,
  type UpgradePackageSpec,
} from "../src/agents/packageUpgrade.ts";
import * as providers from "../src/agents/providerPackages.ts";
import { resolveOnPath } from "@zulv/provider-core/server/launch";

// 一键升级的实测:用 zulv 自己的识别和升级代码(`packageUpgrade.ts`)真跑一次,看版本有没有前进、
// 多没多出入口、改没改 rc 文件。新增或改动一个 Provider 的 `packages` 之前跑一遍。
//
//   vpx apps/server/scripts/upgrade-probe.ts <provider> [<包>]
//       只读:这台机器上的那份怎么装的、当前和最新版本、会跑什么命令。不升级。
//   vpx apps/server/scripts/upgrade-probe.ts <provider> [<包>] --npm <旧版本>
//       在临时目录的 npm 前缀里装旧版本,再用 zulv 的 npm 升级,检查版本和入口(会联网)。
//   vpx apps/server/scripts/upgrade-probe.ts <provider> [<包>] --home <沙箱 HOME> --entry <入口>
//       官方安装器那条路:先自己在沙箱 HOME 里用官方安装器装一个旧版本(各工具怎么装旧版见
//       docs/internals/providers.md 的"一键升级"一节),再用这个跑 zulv 会跑的升级命令。环境只留 HOME、PATH 等几项,
//       前后给沙箱 HOME 拍快照比较。`--path <目录>` 把这些目录排在入口前面(模拟服务端 PATH 上先命中
//       另一份),需要 node / npm 的(pi)也用它带上。
//
// <provider> 是预设 id(claude、codex、pi、omp、opencode、grok、antigravity、kiro、commandcode、fx、
// hermes、devin、deepseek),<包> 是 acp 或 cli(只有一个包的不用写)。

const PRESETS: Readonly<Record<string, ReadonlyArray<UpgradePackageSpec>>> = {
  claude: CLAUDE_PACKAGES,
  codex: CODEX_PACKAGES,
  pi: providers.PI_PACKAGES,
  omp: providers.OMP_PACKAGES,
  opencode: providers.OPENCODE_PACKAGES,
  grok: providers.GROK_PACKAGES,
  antigravity: providers.ANTIGRAVITY_PACKAGES,
  kiro: providers.KIRO_PACKAGES,
  commandcode: providers.COMMANDCODE_PACKAGES,
  fx: providers.FX_PACKAGES,
  hermes: providers.HERMES_PACKAGES,
  devin: providers.DEVIN_PACKAGES,
  deepseek: providers.DEEPSEEK_PACKAGES,
};
/** 预设启动的命令(按 `launch` 找的包用它;和 `agents.ts` 的预设一致)。 */
const LAUNCH: Readonly<Record<string, string>> = {
  claude: "claude-agent-acp",
  codex: "codex-acp",
  pi: "pi",
  omp: "omp",
  opencode: "opencode",
  grok: "grok",
  antigravity: "antigravity",
  kiro: "kiro-cli",
  commandcode: "cmd",
  fx: "fx",
  hermes: "hermes",
  devin: "devin",
  deepseek: "deepseek-acp",
};

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
};
const positional = argv.filter(
  (arg, index) => !arg.startsWith("--") && !argv[index - 1]?.startsWith("--"),
);
const [presetId = "", packageId] = positional;
const specs = PRESETS[presetId];
if (specs === undefined) {
  console.error(
    `usage: upgrade-probe.ts <${Object.keys(PRESETS).join("|")}> [acp|cli] [--npm <old version> | --home <dir> --entry <path>]`,
  );
  process.exit(2);
}
const found =
  packageId === undefined && specs.length === 1
    ? specs[0]
    : specs.find((item) => item.id === packageId);
if (found === undefined) {
  console.error(`${presetId} has packages: ${specs.map((item) => item.id).join(", ")}`);
  process.exit(2);
}
const spec: UpgradePackageSpec = found;

/** `<命令> --version` 的第一行,用沙箱的环境跑(工具启动时会写自己的状态文件,别写到真实 HOME 里)。 */
const askVersion = (command: string, env: NodeJS.ProcessEnv): string | null => {
  try {
    const out = execFileSync(command, ["--version"], {
      encoding: "utf8",
      env,
      cwd: env.TMPDIR ?? tmpdir(),
      timeout: 15_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.split("\n")[0]?.trim() || null;
  } catch {
    return null;
  }
};

const versionOf = (command: string, env: NodeJS.ProcessEnv): string | null => {
  const real = realPathOf(command);
  const fromFiles = installedVersionFromFiles(spec, real);
  if (fromFiles !== null) return normalizeVersion(fromFiles);
  const asked = askVersion(command, env);
  return normalizeVersion(asked === null ? null : (spec.parseVersion?.(asked) ?? asked));
};

const latestOf = async (
  command: string,
  env: NodeJS.ProcessEnv,
  native: boolean,
): Promise<string> => {
  const official = native ? spec.native?.latest : (spec.latest ?? spec.native?.latest);
  if (official !== undefined && (native || spec.npm === false)) return official({ env, command });
  if (spec.npm === false) return "(no source)";
  const out = execFileSync("npm", ["view", `${spec.package}@latest`, "version"], {
    encoding: "utf8",
    env,
    cwd: tmpdir(),
  });
  return out.trim();
};

// ---------- 快照 ----------

type Entry = string; // "f <大小> <mtime>" / "l <目标>" / "d"
function snapshot(root: string): Map<string, Entry> {
  const entries = new Map<string, Entry>();
  const walk = (dir: string) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      const key = relative(root, path);
      if (stat.isSymbolicLink()) entries.set(key, `l ${readlinkSync(path)}`);
      else if (stat.isDirectory()) {
        entries.set(key, "d");
        walk(path);
      } else entries.set(key, `f ${stat.size} ${stat.mtimeMs}`);
    }
  };
  walk(root);
  return entries;
}
/** 前后快照的差别,按前三级目录归拢(npm 缓存这种一次几千个文件的只写个数)。 */
function diff(before: Map<string, Entry>, after: Map<string, Entry>): string[] {
  const groups = new Map<string, string[]>();
  const add = (mark: string, key: string) => {
    const group = key.split("/").slice(0, 3).join("/");
    const list = groups.get(group) ?? [];
    list.push(
      `${mark} ${key}${after.get(key)?.startsWith("l ") ? ` -> ${after.get(key)!.slice(2)}` : ""}`,
    );
    groups.set(group, list);
  };
  for (const [key, value] of after) {
    const old = before.get(key);
    if (old === undefined) add("+", key);
    else if (old !== value && value !== "d") add("~", key);
  }
  for (const key of before.keys()) if (!after.has(key)) add("-", key);
  return [...groups.entries()].flatMap(([group, list]) =>
    list.length > 8 ? [`${group}/… (${list.length} changes)`] : list,
  );
}
const RC_FILES = [".zshrc", ".zprofile", ".zshenv", ".bashrc", ".bash_profile", ".profile"];
const readRc = (home: string) =>
  Object.fromEntries(
    RC_FILES.map((name) => {
      try {
        return [name, readFileSync(join(home, name), "utf8")];
      } catch {
        return [name, null];
      }
    }),
  );

// ---------- 升级 ----------

async function upgrade(command: string, env: NodeJS.ProcessEnv, watch: string): Promise<boolean> {
  const real = realPathOf(command);
  const source = detectInstallSource({ spec, command, real, managed: false });
  const before = versionOf(command, env);
  const latest = await latestOf(command, env, source.kind === "native").catch(
    (error: unknown) => `(${String(error)})`,
  );
  console.log(
    `entry:    ${command}\nreal:     ${real}\nmethod:   ${JSON.stringify(source)}\ncurrent:  ${before}\nlatest:   ${latest}`,
  );
  const plan = planUpgrade({ spec, source, command, real, env });
  if (plan === null) {
    console.log("plan:     (none, zulv would not upgrade this copy)");
    return false;
  }
  console.log(`plan:     ${plan.display}\nplan env: ${JSON.stringify(plan.env)}`);
  const snapBefore = snapshot(watch);
  const rcBefore = readRc(env.HOME ?? "");
  const started = Date.now();
  let said = "";
  try {
    said = await runUpgradePlan(plan, env);
    console.log(`exit:     0 after ${Math.round((Date.now() - started) / 1000)}s`);
  } catch (error) {
    console.log(`failed after ${Math.round((Date.now() - started) / 1000)}s: ${String(error)}`);
  }
  if (said !== "") console.log(`said:     ${said}`);
  const after = versionOf(command, env);
  const moved = after !== null && (before === null || (compareVersions(after, before) ?? 0) > 0);
  console.log(`after:    ${after} (${moved ? "moved" : "DID NOT MOVE"})`);
  console.log(`entry ok: ${askVersion(command, env) ?? "(no --version output)"}`);
  const rcAfter = readRc(env.HOME ?? "");
  const rcChanged = RC_FILES.filter((name) => rcBefore[name] !== rcAfter[name]);
  console.log(
    `rc files: ${rcChanged.length === 0 ? "unchanged" : `CHANGED ${rcChanged.join(", ")}`}`,
  );
  console.log(`changes under ${watch}:`);
  for (const line of diff(snapBefore, snapshot(watch))) console.log(`  ${line}`);
  return moved;
}

/** 沙箱的环境:不带用户 shell 里的 XDG_*、*_HOME,只留升级要的几项。 */
function sandboxEnv(home: string, path: string): NodeJS.ProcessEnv {
  const tmp = join(home, "..", "tmp");
  mkdirSync(tmp, { recursive: true });
  return {
    HOME: home,
    USER: process.env.USER,
    LOGNAME: process.env.LOGNAME,
    SHELL: "/bin/zsh",
    TERM: "dumb",
    LANG: "en_US.UTF-8",
    TMPDIR: tmp,
    PATH: path,
  };
}

const npmOld = flag("--npm");
const home = flag("--home");
if (npmOld !== undefined) {
  if (spec.npm === false) {
    console.error(`${spec.package} is not published on npm for zulv.`);
    process.exit(2);
  }
  const root = mkdtempSync(join(tmpdir(), `zulv-upgrade-${presetId}-`));
  const sandboxHome = join(root, "home");
  mkdirSync(sandboxHome, { recursive: true });
  for (const name of RC_FILES) writeFileSync(join(sandboxHome, name), "");
  const prefix = join(root, "prefix");
  // 前缀里没有自带 npm:走"用 PATH 上的 npm、靠 --prefix 写回"这条路。PATH 上的 Vite+ 垫片 zulv 不用,
  // 这里也跳过,找第一个真的 npm,连同它的 node 放进沙箱的 PATH
  const npmDir = (process.env.PATH ?? "").split(delimiter).find((dir) => {
    const npm = resolveOnPath("npm", { PATH: dir });
    return npm !== null && !/vite-plus/i.test(npm) && !/vite-plus/i.test(realPathOf(npm));
  });
  if (npmDir === undefined) throw new Error("No npm on PATH (other than Vite+).");
  const npm = join(npmDir, "npm");
  const path = [join(prefix, "bin"), npmDir, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(
    delimiter,
  );
  const env = sandboxEnv(sandboxHome, path);
  console.log(`sandbox:  ${root}`);
  execFileSync(
    npm,
    [
      "install",
      "-g",
      "--prefix",
      prefix,
      "--no-fund",
      "--no-audit",
      ...(spec.npmArgs ?? []),
      `${spec.package}@${npmOld}`,
    ],
    {
      stdio: "inherit",
      env,
      cwd: env.TMPDIR,
    },
  );
  const bin = join(prefix, "bin", LAUNCH[presetId] ?? "");
  const command = spec.locate === "launch" ? bin : join(prefix, "bin", spec.locate.bin);
  process.exitCode = (await upgrade(command, env, root)) ? 0 : 1;
} else if (home !== undefined) {
  const entry = flag("--entry");
  if (entry === undefined) throw new Error("--home needs --entry (the installed launcher).");
  // `--path` 的目录排在入口前面:模拟服务端 PATH 上先命中别的那份(omp 按 PATH 找自己)
  const extra = flag("--path");
  const path = [
    ...(extra === undefined ? [] : extra.split(delimiter)),
    dirname(entry),
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ].join(delimiter);
  process.exitCode = (await upgrade(entry, sandboxEnv(home, path), home)) ? 0 : 1;
} else {
  // 只读:这台机器上的那份
  const name = spec.locate === "launch" ? LAUNCH[presetId]! : spec.locate.bin;
  const command = resolveOnPath(name, process.env);
  if (command === null) {
    console.log(`${name} is not on PATH.`);
  } else {
    const real = realPathOf(command);
    const source = detectInstallSource({ spec, command, real, managed: false });
    const plan = planUpgrade({ spec, source, command, real, env: process.env });
    const current = versionOf(command, process.env);
    const latest = await latestOf(command, process.env, source.kind === "native").catch(
      (error: unknown) => `(${String(error)})`,
    );
    console.log(
      `entry:    ${command}\nreal:     ${real}\nmethod:   ${JSON.stringify(source)}\ncurrent:  ${current}\nlatest:   ${latest}\nplan:     ${plan?.display ?? "(none)"}`,
    );
  }
}
