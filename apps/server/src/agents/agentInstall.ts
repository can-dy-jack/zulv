import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { launchSpec, resolveOnPath } from "@zulv/provider-core/server/launch";
import {
  accessSync,
  chmodSync,
  constants,
  createWriteStream,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { killProcessGroup } from "@zulv/provider-core/server/processGroup";

/**
 * 一个平台上的预编译包:下载地址、sha256、解压后的可执行文件(相对解压目录)、以及可选的启动参数。
 * 内置预设一定带 sha256;Registry 的条目有的没写,那就只能信 https 下载,装好后记下实际的 sha256。
 */
export interface BinaryTarget {
  readonly archive: string;
  readonly sha256?: string;
  readonly cmd: string;
  readonly args?: ReadonlyArray<string>;
}

/** 解压用什么命令。Windows 上没有 unzip,用系统自带的 `tar.exe`(bsdtar,Windows 10 起都有,能解 zip)。 */
export function archiveTool(
  archive: string,
  platform: NodeJS.Platform = process.platform,
): ReadonlyArray<string> | undefined {
  const pathname = (() => {
    try {
      return new URL(archive).pathname;
    } catch {
      return archive;
    }
  })();
  if (/\.zip$/i.test(pathname))
    return platform === "win32" ? ["tar", "-xf"] : ["unzip", "-q", "-o"];
  if (/\.(tar\.gz|tgz)$/i.test(pathname)) return ["tar", "-xzf"];
  if (/\.tar\.bz2$/i.test(pathname)) return ["tar", "-xjf"];
  return undefined;
}

/** 当前平台在 Registry / 预编译包里的名字,例如 `darwin-aarch64`;不支持的平台是 null。 */
export function platformTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  const os =
    platform === "darwin"
      ? "darwin"
      : platform === "linux"
        ? "linux"
        : platform === "win32"
          ? "windows"
          : null;
  const cpu = arch === "arm64" ? "aarch64" : arch === "x64" ? "x86_64" : null;
  return os !== null && cpu !== null ? `${os}-${cpu}` : null;
}

/**
 * zulv 能替用户装的 Provider:固定的 npm 包和精确版本(装到自己的目录,不装到全局,
 * 不跑安装脚本;版本写死在代码里,升级要改代码)。装完核对包的名字和版本,不对就当没装。
 * 也可以是各平台的预编译包(`binary`,下载 → 校验 sha256 → 解压),`package` 这时只是个名字。
 */
export interface InstallSpec {
  readonly package: string;
  /** 各平台的预编译包;有它就走下载安装,不用 npm。 */
  readonly binary?: Readonly<Record<string, BinaryTarget>>;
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

/** 安装进度:下载时有已收到的字节(和总大小,服务端给了才有),npm 装包只有阶段。 */
export interface InstallProgress {
  readonly phase: "downloading" | "extracting" | "installing";
  readonly received: number;
  readonly total?: number;
}

interface Job {
  progress: InstallProgress;
  promise: Promise<void>;
  child: ChildProcess | null;
  abort: AbortController | null;
  cancelled: boolean;
}

const BINARY_MARKER = ".zulv-binary.json";
const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 20 * 60_000;

const targetOf = (spec: InstallSpec): BinaryTarget | undefined => {
  const key = platformTarget();
  return key === null ? undefined : spec.binary?.[key];
};

/** 下载地址只认 https(本机回环的 http 给测试用)。 */
function downloadUrl(archive: string): URL {
  const url = new URL(archive);
  const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local))
    throw new Error("Only https downloads are allowed.");
  if (url.username !== "" || url.password !== "")
    throw new Error("Download URLs cannot carry credentials.");
  return url;
}

export interface AgentInstaller {
  /** 已装好的那份可执行文件的绝对路径;没装好(没有、名字或版本不对、不可执行)是 null。 */
  managedCommand(agentId: string, spec: InstallSpec): string | null;
  /** 现在装不了的原因(英文兜底);能装是 undefined。不给 `spec` 按 npm 包算。 */
  blocked(spec?: InstallSpec): string | undefined;
  installing(agentId: string): boolean;
  /** 正在装的进度;没在装是 undefined。 */
  progress(agentId: string): InstallProgress | undefined;
  /** 上次失败的原因;下次安装开始时清掉。 */
  lastError(agentId: string): string | undefined;
  /** 装好才 resolve;同一个 agent 正在装就加入它。失败 reject,message 给人看。`keepPrevious` 为真时先留着旧版本目录,等调用方验证后再 `prune`。 */
  install(
    agentId: string,
    spec: InstallSpec,
    options?: { readonly keepPrevious?: boolean },
  ): Promise<void>;
  /** 取消正在进行的安装;返回有没有在装。 */
  cancel(agentId: string): boolean;
  /** 删掉装的那份;安装还在进行时抛错。 */
  remove(agentId: string): void;
  /** 删掉某个指定版本目录(升级验证失败时回滚用,不动旧版本)。 */
  removeVersion(agentId: string, version: string): void;
  /** 清理掉除 `keepVersion` 以外的旧版本和临时目录。 */
  prune(agentId: string, keepVersion: string): void;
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

/**
 * `node_modules/.bin` 里那个可执行文件的名字。Windows 上 npm 生成的是 `name.cmd` 垫片
 * (同名的那份是 shell 脚本,Windows 执行不了),启动时经 cmd.exe(见 provider-core 的 `launchSpec`)。
 */
export function binShim(name: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? `${name}.cmd` : name;
}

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
    if (spec.binary !== undefined) return verifiedBinary(root, spec);
    const manifest = JSON.parse(
      readFileSync(join(root, "node_modules", ...spec.package.split("/"), "package.json"), "utf8"),
    ) as { name?: unknown; version?: unknown; bin?: unknown };
    if (manifest.name !== spec.package || manifest.version !== spec.version) return null;
    const name = spec.bin ?? pickBin(manifest.bin, spec.package, spec.binCandidates);
    if (name === null) return null;
    const command = join(root, "node_modules", ".bin", binShim(name));
    accessSync(command, constants.X_OK);
    return statSync(command).isFile() ? command : null;
  } catch {
    return null;
  }
}

/** 预编译包:记号文件里的版本对得上(给了 sha256 的也要对得上),可执行文件还在解压目录里并且能执行。 */
function verifiedBinary(root: string, spec: InstallSpec): string | null {
  const target = targetOf(spec);
  if (target === undefined) return null;
  const marker = JSON.parse(readFileSync(join(root, BINARY_MARKER), "utf8")) as {
    version?: unknown;
    sha256?: unknown;
  };
  if (marker.version !== spec.version) return null;
  if (target.sha256 !== undefined && marker.sha256 !== target.sha256) return null;
  const command = join(root, target.cmd);
  const inside = relative(realpathSync(root), realpathSync(command));
  if (inside.startsWith("..") || isAbsolute(inside)) return null;
  accessSync(command, constants.X_OK);
  return statSync(command).isFile() ? command : null;
}

export function createAgentInstaller({
  toolsDir,
  env,
  hasCommand,
}: AgentInstallerOptions): AgentInstaller {
  const jobs = new Map<string, Job>();
  const errors = new Map<string, string>();

  const versionDir = (agentId: string, spec: InstallSpec) => join(toolsDir, agentId, spec.version);

  const blocked = (spec?: InstallSpec): string | undefined => {
    if (spec?.binary !== undefined) {
      const target = targetOf(spec);
      if (target === undefined)
        return `There is no build for ${platformTarget() ?? process.platform}.`;
      const tool = archiveTool(target.archive)?.[0];
      if (tool === undefined) return "Unsupported archive format.";
      return hasCommand(tool) ? undefined : `${tool} was not found on the server's PATH.`;
    }
    if (!hasCommand("npm")) return "npm was not found on the server's PATH.";
    if (!hasCommand("node")) return "Node.js was not found on the server's PATH.";
    return undefined;
  };

  function runNpm(dir: string, spec: InstallSpec, job: Job): Promise<void> {
    // 先自己找到 npm 的真实文件:Windows 上 `npm`(sh 脚本)和 `npm.cmd` 并存,
    // 拿不到就别把一个裸名交给 spawn,报清楚比 ENOENT 有用
    const npmPath = resolveOnPath("npm", env);
    if (npmPath === null) {
      // 找过哪些目录写进 server.log:用户可能装在 nvm / Scoop / 自定义目录,
      // 也可能只是进程启动时 PATH 还是旧的(装了 Node 没重启)
      console.warn(`npm not found; PATH=${env.PATH ?? env.Path ?? ""}`);
      return Promise.reject(new Error("npm was not found on the server's PATH."));
    }
    console.log(`installing ${spec.package} with ${npmPath}`);
    return new Promise((resolve, reject) => {
      let output = "";
      let timedOut = false;
      // Windows 上的 npm 是 npm.cmd,要经 cmd.exe 起(见 provider-core 的 launchSpec)
      const npm = launchSpec(
        npmPath,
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
        { env },
      );
      const child = spawn(npm.command, [...npm.args], {
        ...(npm.shell === true ? { shell: true } : {}),
        cwd: dir,
        env: { ...env, npm_config_update_notifier: "false" },
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
      });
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

  /** 下载 → 边下边算 sha256 → 有给定值而对不上就丢掉 → 解压 → 确认可执行文件在解压目录里。 */
  async function runBinary(dir: string, spec: InstallSpec, job: Job): Promise<void> {
    const target = targetOf(spec);
    if (target === undefined) throw new Error("There is no build for this platform.");
    const tool = archiveTool(target.archive);
    if (tool === undefined) throw new Error("Unsupported archive format.");
    const abort = new AbortController();
    job.abort = abort;
    const timer = setTimeout(() => abort.abort(), DOWNLOAD_TIMEOUT_MS);
    const file = join(dir, ".download");
    let downloaded = "";
    try {
      const response = await fetch(downloadUrl(target.archive), { signal: abort.signal }).catch(
        (error: unknown) => {
          if (job.cancelled) throw new Error("Install cancelled.");
          throw new Error(
            `Download failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        },
      );
      if (!response.ok || response.body === null)
        throw new Error(`Download failed (HTTP ${response.status}).`);
      const length = Number(response.headers.get("content-length"));
      job.progress = {
        phase: "downloading",
        received: 0,
        ...(Number.isFinite(length) && length > 0 ? { total: length } : {}),
      };
      const hash = createHash("sha256");
      let size = 0;
      await pipeline(
        Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
        async function* (source: AsyncIterable<Buffer>) {
          for await (const chunk of source) {
            size += chunk.length;
            if (size > MAX_ARCHIVE_BYTES) throw new Error("The download is too large.");
            hash.update(chunk);
            job.progress = { ...job.progress, received: size };
            yield chunk;
          }
        },
        createWriteStream(file),
        { signal: abort.signal },
      ).catch((error: unknown) => {
        if (job.cancelled) throw new Error("Install cancelled.");
        if (abort.signal.aborted) throw new Error("Install timed out.");
        throw error;
      });
      downloaded = hash.digest("hex");
      if (target.sha256 !== undefined && downloaded !== target.sha256.toLowerCase())
        throw new Error("The download does not match its checksum.");
    } finally {
      clearTimeout(timer);
    }
    job.progress = { phase: "extracting", received: job.progress.received };
    await new Promise<void>((resolve, reject) => {
      let output = "";
      const [toolName, ...args] = tool;
      const command = launchSpec(toolName!, [], { env });
      const child = spawn(
        command.command,
        [...args, file, ...(toolName === "unzip" ? ["-d", dir] : ["-C", dir])],
        {
          ...(command.shell === true ? { shell: true } : {}),
          cwd: dir,
          env,
          stdio: ["ignore", "pipe", "pipe"],
          detached: process.platform !== "win32",
          windowsHide: true,
        },
      );
      job.child = child;
      const keep = (chunk: Buffer) => {
        output = (output + chunk.toString("utf8")).slice(-OUTPUT_TAIL_CHARS);
      };
      child.stdout.on("data", keep);
      child.stderr.on("data", keep);
      child.on("error", (error) =>
        reject(new Error(`Could not run ${toolName}: ${error.message}`)),
      );
      child.on("close", (code) => {
        if (job.cancelled) return reject(new Error("Install cancelled."));
        if (code === 0) return resolve();
        const detail = tail(output);
        reject(new Error(`Extracting failed (exit ${code})${detail === "" ? "" : `: ${detail}`}`));
      });
    });
    rmSync(file, { force: true });
    const command = join(dir, target.cmd);
    const inside = relative(dir, command);
    if (inside.startsWith("..") || isAbsolute(inside))
      throw new Error("The archive's command is outside its folder.");
    try {
      chmodSync(command, 0o755);
    } catch {
      throw new Error("The archive does not contain its command.");
    }
    writeFileSync(
      join(dir, BINARY_MARKER),
      JSON.stringify({ version: spec.version, sha256: target.sha256 ?? downloaded }),
    );
  }

  function prune(agentId: string, keepVersion: string): void {
    const root = join(toolsDir, agentId);
    try {
      for (const entry of readdirSync(root))
        if (entry !== keepVersion) rmSync(join(root, entry), { recursive: true, force: true });
    } catch {
      // 目录不存在就不用清理
    }
  }

  async function run(
    agentId: string,
    spec: InstallSpec,
    job: Job,
    keepPrevious: boolean,
  ): Promise<void> {
    const root = join(toolsDir, agentId);
    // 先装到临时目录,核对没问题再改名:半截装的东西不会被当成装好了
    const staging = join(root, `.installing-${randomUUID()}`);
    mkdirSync(staging, { recursive: true });
    try {
      if (spec.binary === undefined) await runNpm(staging, spec, job);
      else await runBinary(staging, spec, job);
      if (verified(staging, spec) === null)
        throw new Error(
          spec.binary === undefined
            ? `npm installed something other than ${spec.package}@${spec.version}.`
            : "The download did not contain the expected command.",
        );
      const target = versionDir(agentId, spec);
      rmSync(target, { recursive: true, force: true });
      renameSync(staging, target);
      if (!keepPrevious) prune(agentId, spec.version);
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }
  }

  return {
    managedCommand: (agentId, spec) => verified(versionDir(agentId, spec), spec),
    blocked,
    installing: (agentId) => jobs.has(agentId),
    progress: (agentId) => jobs.get(agentId)?.progress,
    lastError: (agentId) => errors.get(agentId),
    install(agentId, spec, options) {
      const running = jobs.get(agentId);
      if (running !== undefined) return running.promise;
      const reason = blocked(spec);
      if (reason !== undefined) return Promise.reject(new Error(reason));
      errors.delete(agentId);
      // run 要用到 job(记子进程、看有没有被取消),所以先建 job 再给它 promise
      const job = {
        child: null,
        abort: null,
        cancelled: false,
        progress: { phase: spec.binary === undefined ? "installing" : "downloading", received: 0 },
      } as unknown as Job;
      job.promise = run(agentId, spec, job, options?.keepPrevious === true)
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
      job.abort?.abort();
      if (job.child !== null) killProcessGroup(job.child);
      return true;
    },
    remove(agentId) {
      if (jobs.has(agentId)) throw new Error("An install is running; cancel it first.");
      rmSync(join(toolsDir, agentId), { recursive: true, force: true });
      errors.delete(agentId);
    },
    removeVersion(agentId, version) {
      if (jobs.has(agentId)) throw new Error("An install is running; cancel it first.");
      rmSync(join(toolsDir, agentId, version), { recursive: true, force: true });
    },
    prune,
  };
}
