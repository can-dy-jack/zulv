import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { killProcessGroup } from "@zulv/provider-core/server/processGroup";

/**
 * zulv 能替用户装的 Provider:固定的 npm 包和精确版本(照 Dispatch:装到自己的目录,不装到全局,
 * 不跑安装脚本;版本写死在代码里,升级要改代码)。装完核对包的名字和版本,不对就当没装。
 */
export interface InstallSpec {
  readonly package: string;
  /** 精确版本(不是范围、不是 latest)。 */
  readonly version: string;
  /**
   * 包提供的可执行文件名(`node_modules/.bin` 下的)。不给就装完读包的 `bin` 推断:
   * 只有一个就用它,否则依次试 `binCandidates` 和不带 scope 的包名。
   */
  readonly bin?: string;
  readonly binCandidates?: ReadonlyArray<string>;
  /** 允许跑包的安装脚本(很多包靠 postinstall 下载平台二进制)。内置的固定包不开。 */
  readonly scripts?: boolean;
}

/** 用户自己装时给界面显示的提示。 */
export interface SetupHint {
  readonly command?: string;
  readonly url?: string;
}

const INSTALL_TIMEOUT_MS = 5 * 60_000;
const OUTPUT_TAIL_CHARS = 2000;
const MESSAGE_CHARS = 400;

export interface AgentInstallerOptions {
  /** 装到这里:`<toolsDir>/<agentId>/<version>/`。 */
  readonly toolsDir: string;
  readonly env: NodeJS.ProcessEnv;
  /** 命令在不在 PATH 里(检查 npm 和 node)。 */
  readonly hasCommand: (command: string) => boolean;
}

interface Job {
  promise: Promise<void>;
  child: ChildProcess | null;
  cancelled: boolean;
}

export interface AgentInstaller {
  /** 已装好的那份可执行文件的绝对路径;没装好(没有、名字或版本不对、不可执行)是 null。 */
  managedCommand(agentId: string, spec: InstallSpec): string | null;
  /** 现在装不了的原因(英文兜底);能装是 undefined。 */
  blocked(): string | undefined;
  installing(agentId: string): boolean;
  /** 上次失败的原因;下次安装开始时清掉。 */
  lastError(agentId: string): string | undefined;
  /** 装好才 resolve;同一个 agent 正在装就加入它。失败 reject,message 给人看。 */
  install(agentId: string, spec: InstallSpec): Promise<void>;
  /** 取消正在进行的安装;返回有没有在装。 */
  cancel(agentId: string): boolean;
  /** 删掉装的那份;安装还在进行时抛错。 */
  remove(agentId: string): void;
}

/** 只留最后几行,截短:npm 的报错在最后。 */
const tail = (text: string): string => {
  const lines = text
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const last = lines.slice(-3).join(" | ");
  return last.length > MESSAGE_CHARS ? `${last.slice(0, MESSAGE_CHARS)}…` : last;
};

const BIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** 从包的 `bin` 字段挑出可执行文件名。 */
export function pickBin(
  manifestBin: unknown,
  packageName: string,
  candidates: ReadonlyArray<string> = [],
): string | null {
  const unscoped = packageName.split("/").pop() ?? packageName;
  let name: string | undefined;
  if (typeof manifestBin === "string") name = unscoped;
  else if (typeof manifestBin === "object" && manifestBin !== null) {
    const names = Object.keys(manifestBin);
    name = names.length === 1 ? names[0] : [...candidates, unscoped].find((c) => names.includes(c));
  }
  return name !== undefined && BIN_NAME.test(name) ? name : null;
}

/** 目录里装的是不是正好这个包这个版本,并且有可执行的入口。 */
function verified(root: string, spec: InstallSpec): string | null {
  try {
    const manifest = JSON.parse(
      readFileSync(join(root, "node_modules", ...spec.package.split("/"), "package.json"), "utf8"),
    ) as { name?: unknown; version?: unknown; bin?: unknown };
    if (manifest.name !== spec.package || manifest.version !== spec.version) return null;
    const name = spec.bin ?? pickBin(manifest.bin, spec.package, spec.binCandidates);
    if (name === null) return null;
    const command = join(root, "node_modules", ".bin", name);
    accessSync(command, constants.X_OK);
    return statSync(command).isFile() ? command : null;
  } catch {
    return null;
  }
}

export function createAgentInstaller({
  toolsDir,
  env,
  hasCommand,
}: AgentInstallerOptions): AgentInstaller {
  const jobs = new Map<string, Job>();
  const errors = new Map<string, string>();

  const versionDir = (agentId: string, spec: InstallSpec) => join(toolsDir, agentId, spec.version);

  const blocked = (): string | undefined => {
    if (process.platform === "win32") return "Installing from zulv is not supported on Windows.";
    if (!hasCommand("npm")) return "npm was not found on the server's PATH.";
    if (!hasCommand("node")) return "Node.js was not found on the server's PATH.";
    return undefined;
  };

  function runNpm(dir: string, spec: InstallSpec, job: Job): Promise<void> {
    return new Promise((resolve, reject) => {
      let output = "";
      let timedOut = false;
      const child = spawn(
        "npm",
        [
          "install",
          "--prefix",
          dir,
          ...(spec.scripts === true ? [] : ["--ignore-scripts"]),
          "--no-save",
          "--no-package-lock",
          "--no-audit",
          "--no-fund",
          "--loglevel=error",
          `${spec.package}@${spec.version}`,
        ],
        {
          cwd: dir,
          env: { ...env, npm_config_update_notifier: "false" },
          stdio: ["ignore", "pipe", "pipe"],
          detached: process.platform !== "win32",
        },
      );
      job.child = child;
      const keep = (chunk: Buffer) => {
        output = (output + chunk.toString("utf8")).slice(-OUTPUT_TAIL_CHARS);
      };
      child.stdout.on("data", keep);
      child.stderr.on("data", keep);
      const timer = setTimeout(() => {
        timedOut = true;
        killProcessGroup(child);
      }, INSTALL_TIMEOUT_MS);
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(new Error(`Could not run npm: ${error.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (job.cancelled) return reject(new Error("Install cancelled."));
        if (timedOut) return reject(new Error("Install timed out."));
        if (code === 0) return resolve();
        const detail = tail(output);
        reject(new Error(`npm install failed (exit ${code})${detail === "" ? "" : `: ${detail}`}`));
      });
    });
  }

  async function run(agentId: string, spec: InstallSpec, job: Job): Promise<void> {
    const root = join(toolsDir, agentId);
    // 先装到临时目录,核对没问题再改名:半截装的东西不会被当成装好了
    const staging = join(root, `.installing-${randomUUID()}`);
    mkdirSync(staging, { recursive: true });
    try {
      await runNpm(staging, spec, job);
      if (verified(staging, spec) === null)
        throw new Error(`npm installed something other than ${spec.package}@${spec.version}.`);
      const target = versionDir(agentId, spec);
      rmSync(target, { recursive: true, force: true });
      renameSync(staging, target);
      // 旧版本和以前失败留下的临时目录
      for (const entry of readdirSync(root))
        if (entry !== spec.version) rmSync(join(root, entry), { recursive: true, force: true });
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }
  }

  return {
    managedCommand: (agentId, spec) => verified(versionDir(agentId, spec), spec),
    blocked,
    installing: (agentId) => jobs.has(agentId),
    lastError: (agentId) => errors.get(agentId),
    install(agentId, spec) {
      const running = jobs.get(agentId);
      if (running !== undefined) return running.promise;
      const reason = blocked();
      if (reason !== undefined) return Promise.reject(new Error(reason));
      errors.delete(agentId);
      // run 要用到 job(记子进程、看有没有被取消),所以先建 job 再给它 promise
      const job = { child: null, cancelled: false } as unknown as Job;
      job.promise = run(agentId, spec, job)
        .catch((error: unknown) => {
          // 用户自己取消的不算失败
          if (!job.cancelled)
            errors.set(agentId, error instanceof Error ? error.message : String(error));
          throw error;
        })
        .finally(() => jobs.delete(agentId));
      jobs.set(agentId, job);
      return job.promise;
    },
    cancel(agentId) {
      const job = jobs.get(agentId);
      if (job === undefined) return false;
      job.cancelled = true;
      if (job.child !== null) killProcessGroup(job.child);
      return true;
    },
    remove(agentId) {
      if (jobs.has(agentId)) throw new Error("An install is running; cancel it first.");
      rmSync(join(toolsDir, agentId), { recursive: true, force: true });
      errors.delete(agentId);
    },
  };
}
