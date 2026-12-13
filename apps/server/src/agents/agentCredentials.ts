import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * 按 agent 自己存的凭据判断登录状态。
 *
 * 有的 agent 没有 ACP 的 `auth/status`,而且**缺凭据也建得起会话**(凭据到发第一个消息才用),
 * 于是握手和 `session/new` 都分辨不出登录状态,深检查会把没登录的当成已登录。这类 agent 的凭据
 * 就放在它自己的文件或环境变量里,直接看那里最准。
 */
export interface CredentialCheck {
  /** 这些环境变量里有任何一个非空就算有凭据。 */
  readonly env?: ReadonlyArray<string>;
  /** 存凭据的文件;路径里的 `~` 是用户主目录,`${VAR}` / `${VAR:-默认值}` 从启动环境展开。 */
  readonly file?: string;
  /** 文件里出现这些 key 之一(值是空的、`~`、`null` 不算)就算有凭据。 */
  readonly keys?: ReadonlyArray<string>;
  /** 没凭据时给用户看的命令(界面提示"在终端里跑它")。 */
  readonly login?: string;
}

/** 凭据检查的结论;没配 `credentials` 的 agent 是 null(由握手和别的探测决定)。 */
export interface CredentialVerdict {
  readonly auth: "authenticated" | "unauthenticated";
  readonly message?: string;
}

const VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 展开凭据路径:`${VAR}` 取环境变量(空的当没设),`${VAR:-默认值}` 没设或为空时用默认值,
 * 开头的 `~` 换成本地用户的主目录。引用不到的变量留空,拼出来的路径自然不存在。
 */
export function expandCredentialPath(
  path: string,
  env: Readonly<Record<string, string | undefined>>,
  home = homedir(),
): string {
  const expanded = path.replace(VARIABLE, (_match, braced, fallback, bare) => {
    const name = (braced ?? bare) as string;
    const value = env[name];
    if (value !== undefined && value !== "") return value;
    return (fallback as string | undefined) ?? "";
  });
  if (!expanded.startsWith("~")) return expanded;
  const rest = expanded.slice(1).replace(/^[\\/]+/, "");
  return rest === "" ? home : join(home, rest);
}

/** YAML 里这个 key 的值(只认单行标量);没有这一项、或者值是空的/`~`/`null` 就是 null。 */
export function storedValueOf(text: string, key: string): string | null {
  const hit = new RegExp(`^[ \\t]*${escapeRegExp(key)}[ \\t]*:[ \\t]*(.*)$`, "m").exec(text);
  const raw = hit?.[1]?.trim() ?? "";
  const value = raw.replace(/^(['"])(.*)\1$/, "$2").trim();
  return value === "" || value === "~" || value === "null" ? null : value;
}

/** 文件里有没有这些 key 之一;文件不存在、读不了都算没有。 */
function fileHasKey(path: string, keys: ReadonlyArray<string>): boolean {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return false;
  }
  return keys.some((key) => storedValueOf(text, key) !== null);
}

/** 环境变量或凭据文件里有没有真凭据。 */
export function hasStoredCredential(
  check: CredentialCheck,
  env: Readonly<Record<string, string | undefined>>,
  home = homedir(),
): boolean {
  for (const name of check.env ?? []) {
    const value = env[name];
    if (value !== undefined && value.trim() !== "") return true;
  }
  const keys = check.keys ?? [];
  if (check.file === undefined || keys.length === 0) return false;
  return fileHasKey(expandCredentialPath(check.file, env, home), keys);
}

/**
 * 凭据检查换成登录状态的结论:有凭据是已登录,没有就是没登录(带上要在终端里跑的命令)。
 * 没配 `credentials` 返回 null —— 那种 agent 的状态仍由握手和 `authProbe` 决定。
 */
export function credentialVerdict(
  check: CredentialCheck | undefined,
  env: Readonly<Record<string, string | undefined>>,
  home = homedir(),
): CredentialVerdict | null {
  if (check === undefined) return null;
  if (hasStoredCredential(check, env, home)) return { auth: "authenticated" };
  return {
    auth: "unauthenticated",
    message:
      check.login === undefined
        ? "The agent is not signed in."
        : `The agent is not signed in. Run \`${check.login}\` in a terminal.`,
  };
}
