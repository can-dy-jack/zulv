import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, normalize, sep } from "node:path";
import type { PluginSource } from "@zulv/contracts";
import { git } from "../workspace/git.ts";
import { batchSshEnv } from "../workspace/gitRemote.ts";
import { copyPluginTree, isInside, PluginSourceError, type CopyLimits } from "./files.ts";

const CLONE_TIMEOUT_MS = 3 * 60_000;

/** 允许的 Git 地址:https / http / ssh / git 协议、`user@host:path` 的 scp 写法,和本机的 file://。 */
export function isAllowedGitUrl(url: string): boolean {
  if (url.startsWith("-") || /\s/.test(url)) return false;
  // `ext::` 之类的远程助手会执行命令
  if (/^[A-Za-z][A-Za-z0-9+.-]*::/.test(url)) return false;
  if (/^(https?|ssh|git|file):\/\//i.test(url)) return true;
  return /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^/\\]/.test(url);
}

/** 仓库里的子目录:相对路径、不能跳出仓库;"" 是仓库根。 */
export function safeSubdir(subdir: string | undefined): string | null {
  if (subdir === undefined || subdir.trim() === "" || subdir.trim() === ".") return "";
  const clean = normalize(subdir.trim().replace(/\\/g, "/"));
  if (
    isAbsolute(clean) ||
    clean === ".." ||
    clean.startsWith(`..${sep}`) ||
    clean.startsWith("../")
  )
    return null;
  return clean;
}

const expandHome = (path: string): string =>
  path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;

export interface FetchedSource {
  /** Git 来源检出的提交。 */
  readonly commit?: string;
  /** 记下来的来源(目录展开了 `~`)。 */
  readonly origin: PluginSource;
}

const gitFailure = (what: string, stderr: string): PluginSourceError =>
  new PluginSourceError(
    `${what}: ${stderr.trim().split("\n").slice(-3).join(" ") || "git failed"}`,
  );

/**
 * 把来源复制进 `dest`(还不存在的目录)。目录来源要是服务端那台电脑上的绝对路径;
 * Git 来源先克隆到临时目录、切到 `ref`,再复制要的子目录(不带 `.git`,子模块不取)。
 * 联网用服务端那台电脑上已有的凭据,不弹出等输入的提示。
 */
export async function fetchSource(
  source: PluginSource,
  dest: string,
  limits?: CopyLimits,
): Promise<FetchedSource> {
  if (source.kind === "directory") {
    const path = expandHome(source.path.trim());
    if (!isAbsolute(path))
      throw new PluginSourceError("Use an absolute path on the server's computer.");
    copyPluginTree(path, dest, limits);
    return { origin: { kind: "directory", path } };
  }
  const url = source.url.trim();
  if (!isAllowedGitUrl(url)) throw new PluginSourceError(`Not a supported Git URL: ${url}`);
  const subdir = safeSubdir(source.subdir);
  if (subdir === null)
    throw new PluginSourceError("The subdirectory must stay inside the repository.");
  const ref = source.ref?.trim() ?? "";
  if (ref.startsWith("-")) throw new PluginSourceError(`Not a valid Git ref: ${ref}`);
  const temp = mkdtempSync(join(tmpdir(), "zulv-plugin-"));
  try {
    const env = await batchSshEnv(temp);
    const clone = await git(
      ["clone", "--quiet", "--no-tags", "--", url, join(temp, "repo")],
      temp,
      {
        env,
        timeoutMs: CLONE_TIMEOUT_MS,
      },
    );
    if (clone.timedOut) throw new PluginSourceError("Cloning the repository timed out.");
    if (clone.code !== 0) throw gitFailure("Could not clone the repository", clone.stderr);
    const repo = join(temp, "repo");
    if (ref !== "") {
      // 分支名先当远端分支认(克隆下来只有默认分支是本地的),再当标签、提交
      let commit: string | null = null;
      for (const candidate of [`refs/remotes/origin/${ref}`, ref]) {
        const found = await git(
          ["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`],
          repo,
        );
        if (found.code === 0) {
          commit = found.stdout.trim();
          break;
        }
      }
      if (commit === null) {
        // 克隆不带标签:按名字单独取一次
        const fetched = await git(["fetch", "--quiet", "--depth=1", "origin", "--", ref], repo, {
          env,
          timeoutMs: CLONE_TIMEOUT_MS,
        });
        if (fetched.code === 0) {
          const head = await git(["rev-parse", "--verify", "--quiet", "FETCH_HEAD^{commit}"], repo);
          if (head.code === 0) commit = head.stdout.trim();
        }
      }
      if (commit === null)
        throw new PluginSourceError(`The repository has no branch, tag or commit "${ref}".`);
      const checkout = await git(["checkout", "--quiet", "--detach", commit], repo);
      if (checkout.code !== 0) throw gitFailure(`Could not check out ${ref}`, checkout.stderr);
    }
    const head = await git(["rev-parse", "HEAD"], repo);
    if (head.code !== 0) throw gitFailure("Could not read the commit", head.stderr);
    const pluginDir = subdir === "" ? repo : join(repo, subdir);
    let realDir: string;
    try {
      realDir = realpathSync(pluginDir);
    } catch {
      throw new PluginSourceError(`The repository has no directory "${subdir}".`);
    }
    if (!isInside(realpathSync(repo), realDir))
      throw new PluginSourceError("The subdirectory must stay inside the repository.");
    copyPluginTree(realDir, dest, limits);
    return {
      commit: head.stdout.trim(),
      origin: {
        kind: "git",
        url,
        ...(ref === "" ? {} : { ref }),
        ...(subdir === "" ? {} : { subdir }),
      },
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
