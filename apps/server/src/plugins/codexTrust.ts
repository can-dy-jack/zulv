import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { launchSpec } from "@zulv/provider-core/server/launch";

// Codex 只跑信任过的 hook(按定义的哈希),会话级的 hook(`CODEX_CONFIG`)也一样。信任可以和 hook 一起放在
// 同一层会话配置里(`hooks.state."<key>".trusted_hash`,研究记录 g1 §2C 实测),不写用户的 config.toml。
// 哈希和 key 是 Codex 的内部格式,不自己算:起一次 codex-acp,`initialize` 后问 `_codex/hooks/list`,
// 按 (启动命令, 配置) 缓存到磁盘。桥接命令保持不变、会话的数据走环境变量,哈希就一直稳定。

export interface CodexLaunch {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
  /** 命令和环境变化时会变(`agents.launchSpec` 的 key)。 */
  readonly key: string;
}

interface ListedHook {
  readonly key: string;
  readonly command?: string;
  readonly source?: string;
  readonly currentHash?: string;
}

const PROBE_TIMEOUT_MS = 30_000;

/** 起 codex-acp 列出会话级 hook(不登录、不开会话)。 */
function listSessionHooks(launch: CodexLaunch, config: unknown): Promise<ListedHook[]> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...launch.env, CODEX_CONFIG: JSON.stringify(config) };
    const spec = launchSpec(launch.command, launch.args, { env });
    const child = spawn(spec.command, [...spec.args], {
      ...(spec.shell === true ? { shell: true } : {}),
      env,
      cwd: tmpdir(),
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    let buffer = "";
    const finish = (error: Error | null, hooks: ListedHook[] = []) => {
      clearTimeout(timer);
      child.kill();
      if (error === null) resolve(hooks);
      else reject(error);
    };
    const timer = setTimeout(
      () => finish(new Error("codex-acp did not list its hooks in time")),
      PROBE_TIMEOUT_MS,
    );
    const send = (id: number, method: string, params: unknown) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    child.on("error", (error) => finish(error));
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let message: { id?: unknown; result?: { hooks?: unknown }; error?: { message?: string } };
        try {
          message = JSON.parse(line) as typeof message;
        } catch {
          continue;
        }
        if (message.id === 1) send(2, "_codex/hooks/list", { cwd: tmpdir() });
        else if (message.id === 2) {
          if (message.error !== undefined)
            return finish(new Error(message.error.message ?? "codex-acp refused to list hooks"));
          const hooks = message.result?.hooks;
          return finish(null, Array.isArray(hooks) ? (hooks as ListedHook[]) : []);
        }
      }
    });
    send(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
  });
}

/** 合并用户自己的 `CODEX_CONFIG`:我们的处理器接在同一事件的用户处理器后面(key 按位置算)。 */
export function mergeCodexConfig(
  user: string | undefined,
  hooks: Readonly<Record<string, ReadonlyArray<unknown>>>,
): Record<string, unknown> {
  let base: Record<string, unknown> = {};
  if (user !== undefined && user.trim() !== "")
    try {
      const parsed = JSON.parse(user) as unknown;
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed))
        base = parsed as Record<string, unknown>;
    } catch {
      // 用户的值不是 JSON:codex-acp 自己也读不了,我们只放自己的
    }
  const userHooks =
    typeof base.hooks === "object" && base.hooks !== null
      ? (base.hooks as Record<string, unknown>)
      : {};
  const merged: Record<string, unknown> = { ...userHooks };
  for (const [event, groups] of Object.entries(hooks)) {
    const existing = Array.isArray(userHooks[event]) ? (userHooks[event] as unknown[]) : [];
    merged[event] = [...existing, ...groups];
  }
  return { ...base, hooks: merged };
}

export function createCodexTrust(cachePath: string) {
  let cache: Record<string, Record<string, string>> | null = null;
  const pending = new Map<string, Promise<Record<string, string>>>();
  const load = () => {
    if (cache !== null) return cache;
    try {
      cache = JSON.parse(readFileSync(cachePath, "utf8")) as Record<string, Record<string, string>>;
    } catch {
      cache = {};
    }
    return cache;
  };
  const save = () => {
    try {
      mkdirSync(dirname(cachePath), { recursive: true });
      const temp = `${cachePath}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(cache));
      renameSync(temp, cachePath);
    } catch (error) {
      console.warn("could not save the Codex hook trust cache", error);
    }
  };

  return {
    /**
     * 带上信任状态的完整 `CODEX_CONFIG`:只信任命令等于 `bridgeCommand` 的会话级 hook(用户自己的不动)。
     * 列不出来就抛错(这次会话不接 hooks)。
     */
    async config(
      launch: CodexLaunch,
      hooks: Readonly<Record<string, ReadonlyArray<unknown>>>,
      bridgeCommand: string,
    ): Promise<Record<string, unknown>> {
      const user = launch.env.CODEX_CONFIG ?? process.env.CODEX_CONFIG;
      const config = mergeCodexConfig(user, hooks);
      const cacheKey = JSON.stringify([launch.key, config]);
      let state = load()[cacheKey];
      if (state === undefined) {
        let probing = pending.get(cacheKey);
        if (probing === undefined) {
          probing = listSessionHooks(launch, config)
            .then((listed) =>
              Object.fromEntries(
                listed
                  .filter(
                    (hook) =>
                      hook.source === "sessionFlags" &&
                      hook.command === bridgeCommand &&
                      typeof hook.currentHash === "string",
                  )
                  .map((hook) => [hook.key, hook.currentHash!]),
              ),
            )
            .finally(() => pending.delete(cacheKey));
          pending.set(cacheKey, probing);
        }
        state = await probing;
        if (Object.keys(state).length === 0)
          throw new Error("codex-acp listed none of zulv's hooks (an older Codex?)");
        load()[cacheKey] = state;
        save();
      }
      const merged = config.hooks as Record<string, unknown>;
      const userState =
        typeof merged.state === "object" && merged.state !== null
          ? (merged.state as Record<string, unknown>)
          : {};
      return {
        ...config,
        hooks: {
          ...merged,
          state: {
            ...userState,
            ...Object.fromEntries(
              Object.entries(state).map(([key, hash]) => [key, { trusted_hash: hash }]),
            ),
          },
        },
      };
    },

    /** 测试用:缓存文件在不在。 */
    cached: (): boolean => existsSync(cachePath),
  };
}

export type CodexTrust = ReturnType<typeof createCodexTrust>;
