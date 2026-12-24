import { execFile, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { launchSpec } from "@zulv/provider-core/server/launch";
import type { AgentAccount } from "@zulv/contracts";
import {
  isQoderTarget,
  parseKiroWhoami,
  queryVibeAcp,
  resolveCodexAppServerCommand,
  VibeRpcError,
  type VibeAcpAccountData,
} from "@zulv/usage/server";

/**
 * 轻量账号探测:部分 ACP agent(如 Codex、Kiro、GitHub Copilot CLI)没有实现 ACP 的 `auth/status`,
 * 握手和建会话拿不到邮箱/用户名。这里用各 CLI 自带的只读查询拿到账号标签与套餐信息,
 * 供设置页与模型选择器区分多账号;问不出来一律返回 null(保持原握手结论)。
 */

const PROBE_TIMEOUT_MS = 8_000;
const MAX_OUTPUT_BYTES = 64 * 1024;

export interface AccountProbeResult {
  readonly auth: "authenticated" | "unauthenticated";
  readonly account?: AgentAccount;
  /** 未登录时给用户的终端登录提示命令。 */
  readonly login?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

/** 解析 Codex `app-server` 的 `account/read` 响应。 */
export function parseCodexAccountRead(result: unknown): AccountProbeResult | null {
  if (!isRecord(result)) return null;
  const account = isRecord(result["account"]) ? result["account"] : null;
  const requiresOpenaiAuth = result["requiresOpenaiAuth"] === true;
  if (account === null) {
    return requiresOpenaiAuth ? { auth: "unauthenticated", login: "codex login" } : null;
  }
  const type = asString(account["type"]);
  if (type === "apiKey") {
    return { auth: "authenticated", account: { label: "API Key" } };
  }
  const email = asString(account["email"]);
  const planType = asString(account["planType"]);
  if (type === "chatgpt" || email !== null) {
    return {
      auth: "authenticated",
      account: {
        label: email ?? "ChatGPT",
        ...(email !== null && planType !== null ? { detail: planType } : {}),
      },
    };
  }
  return null;
}

/** 解析 `gh api user` 的 JSON 输出。 */
export function parseGithubUser(raw: string): AccountProbeResult | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    const login = asString(parsed["login"]);
    if (login === null) return null;
    const email = asString(parsed["email"]);
    return {
      auth: "authenticated",
      account: {
        label: login,
        ...(email !== null && email !== login ? { detail: email } : {}),
      },
    };
  } catch {
    return null;
  }
}

/** 解析 `qodercli status -o json`(1.1.86 实测)的账号信息;未登录时返回终端登录提示。 */
export function parseQoderStatus(raw: string, login = "qodercli login"): AccountProbeResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed["logged_in"] === false) return { auth: "unauthenticated", login };
  const email = asString(parsed["email"]);
  const username = asString(parsed["username"]);
  const label = email ?? username;
  if (label === null) {
    return parsed["logged_in"] === true ? { auth: "authenticated" } : null;
  }
  const accountType = asString(parsed["account_type"]);
  const detail =
    email !== null && username !== null && username !== email
      ? username
      : accountType !== null && accountType !== "user" && accountType !== label
        ? accountType
        : null;
  return {
    auth: "authenticated",
    account: { label, ...(detail === null ? {} : { detail }) },
  };
}

/** 解析 Mistral Vibe(`vibe-acp`)的 `_auth/status` + `_identity/read` + `_account/read` 结果。 */
export function parseVibeAccount(data: VibeAcpAccountData): AccountProbeResult | null {
  if (data.authStatus?.["authenticated"] === false) {
    return { auth: "unauthenticated", login: "vibe-acp --setup" };
  }
  const accountStatus = asString(data.account?.["status"])?.toLowerCase() ?? "";
  if (accountStatus === "missing_key" || accountStatus === "unauthorized") {
    return { auth: "unauthenticated", login: "vibe-acp --setup" };
  }
  const identity = data.identity;
  const email = asString(identity?.["email"]);
  const first = asString(identity?.["first_name"] ?? identity?.["firstName"]);
  const last = asString(identity?.["last_name"] ?? identity?.["lastName"]);
  const fullName = first !== null && last !== null ? `${first} ${last}` : first;
  const workspace = isRecord(identity?.["workspace"]) ? identity["workspace"] : null;
  const org = isRecord(identity?.["organization"]) ? identity["organization"] : null;
  const workspaceName = asString(workspace?.["name"]) ?? asString(org?.["name"]);

  const plan = isRecord(data.account?.["plan"]) ? data.account["plan"] : null;
  const planKind = asString(plan?.["kind"])?.toLowerCase() ?? null;
  const planTitle = asString(plan?.["title"]) ?? asString(plan?.["name"]);

  const label = email ?? fullName ?? (planKind === "api" ? "API Key" : workspaceName);
  const detail = planTitle ?? workspaceName;
  if (label !== null) {
    return {
      auth: "authenticated",
      account: {
        label,
        ...(detail !== null && detail !== label ? { detail } : {}),
      },
    };
  }
  if (data.authStatus?.["authenticated"] === true) return { auth: "authenticated" };
  return null;
}

function runCodexAccountRead(
  command: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<unknown> {
  const resolved = resolveCodexAppServerCommand(command);
  const [file, ...args] = resolved;
  if (file === undefined) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    let buffer = "";
    const launch = launchSpec(file, args, { env });
    const child = spawn(launch.command, [...launch.args], {
      ...(launch.shell === true ? { shell: true } : {}),
      cwd: tmpdir(),
      env,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    const finish = (value: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) child.kill();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    child.on("error", () => finish(null));
    child.on("exit", () => finish(null));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (buffer.length > MAX_OUTPUT_BYTES) {
        finish(null);
        return;
      }
      buffer += chunk;
      let nl = buffer.indexOf("\n");
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line !== "") {
          try {
            const msg: unknown = JSON.parse(line);
            if (isRecord(msg) && msg["id"] === 2) {
              finish(msg["error"] === undefined ? (msg["result"] ?? null) : null);
              return;
            }
          } catch {
            // 忽略非 JSON 日志行
          }
        }
        nl = buffer.indexOf("\n");
      }
    });
    try {
      // codex app-server 要求先发 initialized 通知才受理 account/read,且不能提前 end stdin(EOF 会触发立即退出)
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            clientInfo: { name: "zulv", title: "zulv", version: "1.0.0" },
            capabilities: {},
          },
        })}\n${JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} })}\n${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "account/read", params: {} })}\n`,
      );
    } catch {
      finish(null);
    }
  });
}

function execText(
  file: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<{ readonly code: number | null; readonly output: string } | null> {
  return new Promise((resolve) => {
    const launch = launchSpec(file, args, { env });
    execFile(
      launch.command,
      [...launch.args],
      {
        ...(launch.shell === true ? { shell: true } : {}),
        cwd: tmpdir(),
        env,
        timeout: timeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error !== null && (error as NodeJS.ErrnoException).code === "ENOENT") {
          resolve(null);
          return;
        }
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : null;
        resolve({ code, output: `${stdout}${stderr}` });
      },
    );
  });
}

const QODER_LAUNCHERS = new Set(["npx", "npx.cmd", "node", "node.exe", "bun", "bun.exe", "bunx"]);

/**
 * 拼出查 Qoder 状态的命令:`qodercli status -o json`。Registry 的 npx 分发和 `node` 脚本启动时
 * 保留到包/脚本为止的参数、去掉启动 ACP 的 `--acp`,再追 status;直接是 qodercli 可执行文件就只用它。
 */
function qoderStatusInvocation(command: ReadonlyArray<string>): ReadonlyArray<string> | null {
  const [file, ...args] = command;
  if (file === undefined || file === "") return null;
  const statusArgs = ["status", "-o", "json"];
  const name = file.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
  if (QODER_LAUNCHERS.has(name)) {
    return [file, ...args.filter((arg) => arg !== "--acp"), ...statusArgs];
  }
  return [file, ...statusArgs];
}

/** 按 Provider 探测当前登录账号(邮箱/用户名/套餐);不支持或问不出来返回 null。 */
export async function probeProviderAccount(
  providerKey: string | null | undefined,
  command: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
): Promise<AccountProbeResult | null> {
  if (
    isQoderTarget({
      agentId: providerKey ?? "",
      provider: providerKey ?? "",
      command,
    })
  ) {
    const invocation = qoderStatusInvocation(command);
    const [file, ...args] = invocation ?? [];
    if (file === undefined) return null;
    const res = await execText(file, args, { ...env, NO_COLOR: "1" });
    if (res === null) return null;
    const lower = invocation?.join(" ").toLowerCase() ?? "";
    const login =
      lower.includes("qoderclicn") || lower.includes("@qodercn-ai")
        ? "qoderclicn login"
        : "qodercli login";
    return parseQoderStatus(res.output, login);
  }
  if (providerKey === "codex") {
    const result = await runCodexAccountRead(command, env);
    return parseCodexAccountRead(result);
  }
  if (providerKey === "kiro") {
    const bin = command[0];
    if (bin === undefined) return null;
    const res = await execText(bin, ["whoami"], { ...env, NO_COLOR: "1" });
    if (res === null) return null;
    const parsed = parseKiroWhoami(res.output, res.code);
    if (!parsed.loggedIn) return { auth: "unauthenticated", login: "kiro-cli login" };
    return parsed.email === null
      ? { auth: "authenticated" }
      : { auth: "authenticated", account: { label: parsed.email } };
  }
  if (providerKey === "github-copilot-cli") {
    const res = await execText("gh", ["api", "user"], {
      ...env,
      GH_PROMPT_DISABLED: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
    });
    if (res === null || res.code !== 0) return null;
    return parseGithubUser(res.output);
  }
  if (providerKey === "vibe" || providerKey === "mistral-vibe") {
    try {
      const data = await queryVibeAcp(command, { ...env, NO_COLOR: "1" }, PROBE_TIMEOUT_MS);
      return parseVibeAccount(data);
    } catch (error) {
      if (error instanceof VibeRpcError && error.code === -32000) {
        return { auth: "unauthenticated", login: "vibe-acp --setup" };
      }
      return null;
    }
  }
  return null;
}
