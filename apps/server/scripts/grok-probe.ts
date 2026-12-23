import { mkdtempSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpConnection } from "@zulv/provider-acp/server/connection";
import {
  parseGrokUsage,
  acpContextSize,
  acpModelCatalog,
} from "@zulv/provider-acp/server/acpAdapter";
import { parseGrokQuota } from "@zulv/usage/server/providers/grok";

// grok 2.0(unified)实测 probe:用 zulv 生产握手的**精确** clientCapabilities 驱动真实 grok,
// 录下线格式并当场用 zulv 的解析器回放,验证用量(_meta.usage)/上下文大小(totalContextTokens)/
// 额度探测(_x.ai/billing 及替代方法)的接线在 2.0 下是否还成立。
//
// 用法:
//   vpx apps/server/scripts/grok-probe.ts [--cwd DIR] [--out FILE]
//       [--scenario NAME,...] [-- <agent command args...>]   (默认 grok agent stdio)
//
// 场景(默认全部,按顺序):handshake quota session turn tool
// 会真实消耗用户账号的一点点额度(提示词都极短);agent 自己读 ~/.grok 凭据,probe 不碰密钥,
// 日志里 sk- 形状的一律打码。权限请求一律自动"允许本次"并记录。

const argv = process.argv.slice(2);
const separator = argv.indexOf("--");
const own = separator === -1 ? argv : argv.slice(0, separator);
const agentArgs = separator === -1 ? [] : argv.slice(separator + 1);
const option = (name: string, fallback: string) => {
  const index = own.indexOf(name);
  return index === -1 ? fallback : (own[index + 1] ?? fallback);
};

const cwd = option("--cwd", mkdtempSync(join(tmpdir(), "grok-probe-")));
const out = option("--out", join(cwd, "probe-log.jsonl"));
const scenarios = new Set(option("--scenario", "handshake,quota,session,turn,tool").split(","));
// --minimal-caps:用空 clientCapabilities 握手(和生产额度探测 askGrok 一模一样),验证扩展方法不受能力声明影响
const minimalCaps = own.includes("--minimal-caps");
const [command = "grok", ...rest] = agentArgs;
const args = agentArgs.length > 0 ? rest : ["agent", "stdio"];

const started = Date.now();
let seq = 0;
const redact = (value: unknown): unknown =>
  typeof value === "string"
    ? value
        .replace(/sk-[A-Za-z0-9_-]{6,}/g, "sk-***")
        .replace(/Bearer [A-Za-z0-9._-]{6,}/g, "Bearer ***")
    : Array.isArray(value)
      ? value.map(redact)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)]))
        : value;
const log = (entry: Record<string, unknown>) => {
  const line = { seq: ++seq, t: Date.now() - started, ...entry };
  appendFileSync(out, `${JSON.stringify(redact(line))}\n`);
};
writeFileSync(out, "");
console.log(`log: ${out}\ncwd: ${cwd}\nagent: ${command} ${args.join(" ")}`);

const connection = new AcpConnection({ command, args, cwd });

/** agent 发来的请求:权限请求自动允许本次并记录,其余(提问等)拒绝并记录。 */
const permissionLog: { scenario: string; params: unknown }[] = [];
let scenario = "handshake";
connection.onRequest((message, reply) => {
  const params = message.params as Record<string, unknown> | undefined;
  if (message.method === "session/request_permission") {
    permissionLog.push({ scenario, params });
    log({ dir: "in", kind: "agent-request", method: message.method, scenario, params });
    const options = (params?.options ?? []) as { optionId: string; kind: string }[];
    const allow = options.find((o) => o.kind === "allow_once") ?? options[0];
    reply({ outcome: { outcome: "selected", optionId: allow?.optionId } });
    return;
  }
  log({ dir: "in", kind: "agent-request", method: message.method, scenario, params });
  if (message.method === "elicitation/create") {
    reply({ action: "decline" });
    return;
  }
  throw new Error(`probe does not implement client method ${message.method}`);
});

const updates: { t: number; update: Record<string, any> }[] = [];
connection.onNotification((message) => {
  if (message.method !== "session/update") return;
  const update = (message.params as { update?: Record<string, any> } | undefined)?.update ?? {};
  updates.push({ t: Date.now() - started, update });
  const brief =
    update.sessionUpdate === "agent_message_chunk"
      ? { sessionUpdate: update.sessionUpdate, text: update.content?.text }
      : update;
  log({ dir: "in", kind: "notification", scenario, update: brief });
});

/** 调一个可能不存在的扩展方法,成功回 result,失败回 { error }。 */
const tryMethod = async (method: string, params: Record<string, unknown> = {}) => {
  log({ dir: "out", kind: "request", method, scenario, params });
  try {
    const result = await connection.request<Record<string, any>>(method, params);
    log({ dir: "in", kind: "response", method, scenario, result });
    return { ok: true as const, result };
  } catch (error) {
    const e = error as { code?: unknown; message?: unknown; data?: unknown };
    const failure = { code: e?.code, message: e?.message ?? String(error), data: e?.data };
    log({ dir: "in", kind: "error", method, scenario, error: failure });
    return { ok: false as const, error: failure };
  }
};

let sessionId = "";
let knownModels = new Set<string>();

const prompt = async (text: string, label: string) => {
  scenario = label;
  const before = updates.length;
  log({ dir: "out", kind: "request", method: "session/prompt", scenario, text });
  const result = await connection.request<Record<string, any>>("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text }],
  });
  log({ dir: "in", kind: "response", method: "session/prompt", scenario, result });
  const mine = updates.slice(before);
  console.log(`[${label}] stopReason=${result.stopReason} updates=${mine.length}`);
  console.log(`[${label}] usage=${JSON.stringify(result.usage)}`);
  console.log(`[${label}] _meta=${JSON.stringify(result._meta)}`);
  // 当场用 zulv 的解析器回放响应,验证接线
  const grok = parseGrokUsage(result._meta, knownModels);
  console.log(`[${label}] parseGrokUsage=${JSON.stringify(grok)}`);
  log({ dir: "local", kind: "parser-check", scenario, grok });
  return { result, mine };
};

try {
  // ---- handshake:zulv 生产握手对 grok 的精确声明(无 cursors/rewind、无 terminal_output)----
  scenario = "handshake";
  const init = await connection.request<Record<string, any>>("initialize", {
    protocolVersion: 1,
    clientCapabilities: minimalCaps
      ? {}
      : {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          session: { compaction: {}, notices: {}, promptSuggestions: {} },
          elicitation: { form: {}, url: {} },
        },
  });
  log({ dir: "in", kind: "response", method: "initialize", scenario, result: init });
  console.log(`[handshake] agentInfo=${JSON.stringify(init.agentInfo)}`);
  console.log(`[handshake] agentCapabilities=${JSON.stringify(init.agentCapabilities)}`);
  console.log(
    `[handshake] _meta=${JSON.stringify(init._meta)} authMethods=${JSON.stringify(init.authMethods)}`,
  );

  // ---- quota:不开会话,直接问扩展方法(和 zulv 额度探测同一姿势)----
  if (scenarios.has("quota")) {
    scenario = "quota";
    for (const method of ["_x.ai/billing", "_x.ai/account/usage", "auth/status"]) {
      const r = await tryMethod(method);
      if (r.ok) {
        console.log(`[quota] ${method} OK: ${JSON.stringify(r.result)}`);
        if (method === "_x.ai/billing" || method === "_x.ai/account/usage") {
          const quota = parseGrokQuota("grok", "grok", r.result, Date.now());
          console.log(`[quota] ${method} parseGrokQuota=${JSON.stringify(quota)}`);
          log({ dir: "local", kind: "parser-check", scenario, method, quota });
        }
      } else {
        console.log(`[quota] ${method} failed: ${JSON.stringify(r.error)}`);
      }
    }
  }

  // ---- session:建会话,看模型清单 / configOptions / 上下文大小 ----
  scenario = "session";
  const created = await connection.request<Record<string, any>>("session/new", {
    cwd,
    mcpServers: [],
  });
  sessionId = created.sessionId as string;
  log({ dir: "in", kind: "response", method: "session/new", scenario, result: created });
  console.log(`[session] configOptions=${JSON.stringify(created.configOptions)}`);
  console.log(`[session] modes=${JSON.stringify(created.modes)}`);
  console.log(`[session] models=${JSON.stringify(created.models)}`);
  // 拼会话自己报的模型 id 清单(knownModelIdsOf 的逻辑,它没导出)
  for (const option of (created.configOptions ?? []) as any[]) {
    const walk = (choices: any[]): void => {
      for (const choice of choices ?? []) {
        if (typeof choice.value === "string" && choice.value !== "") knownModels.add(choice.value);
        if (Array.isArray(choice.options)) walk(choice.options);
      }
    };
    if (option.category === "model") walk(option.options);
  }
  for (const model of (created.models?.availableModels ?? []) as any[]) {
    if (typeof model.modelId === "string" && model.modelId !== "") knownModels.add(model.modelId);
  }
  const contextSize = acpContextSize(created);
  console.log(`[session] knownModels=${JSON.stringify([...knownModels])}`);
  console.log(`[session] acpContextSize=${contextSize}`);
  log({ dir: "local", kind: "parser-check", scenario, contextSize, knownModels: [...knownModels] });

  // ---- switch:切模型看配置项如何变化(上下文大小 / fast 的设置通道、官方与第三方的区分字段)----
  if (scenarios.has("switch")) {
    scenario = "switch";
    const dumpSetup = (label: string, setup: Record<string, any>) => {
      const options = (setup.configOptions ?? []) as any[];
      const models = (setup.models?.availableModels ?? []) as any[];
      console.log(`[switch:${label}] configOptions=${JSON.stringify(options)}`);
      console.log(
        `[switch:${label}] currentModel=${setup.models?.currentModelId} fastIds=${JSON.stringify(models.map((m) => m.modelId).filter((id: string) => /fast/i.test(id)))}`,
      );
      log({
        dir: "local",
        kind: "setup-dump",
        scenario,
        label,
        options,
        currentModel: setup.models?.currentModelId,
      });
    };
    const setOption = async (configId: string, value: string) => {
      const response = await connection.request<Record<string, any>>("session/set_config_option", {
        sessionId,
        configId,
        value,
      });
      log({
        dir: "in",
        kind: "response",
        method: "session/set_config_option",
        scenario,
        configId,
        value,
        result: response,
      });
      return response;
    };
    // 官方 / 第三方的区分字段:完整 _meta 对比
    for (const id of ["default", "grok-4.7", "grok-4.6", "claude-opus-5-6"]) {
      const m = ((created.models?.availableModels ?? []) as any[]).find((x) => x.modelId === id);
      console.log(`[switch:meta:${id}] ${JSON.stringify(m)}`);
    }
    dumpSetup("initial", created);
    // 切到 grok-4.7(带 contextWindows 的官方模型),看是否冒出上下文配置项
    const to47 = await setOption("model", "grok-4.7");
    dumpSetup("grok-4.7", to47);
    const contextOption = ((to47.configOptions ?? []) as any[]).find((o) =>
      /context/i.test(`${o.id} ${o.name ?? ""}`),
    );
    if (contextOption !== undefined) {
      console.log(`[switch:context] option=${JSON.stringify(contextOption)}`);
      for (const choice of (contextOption.options ?? []) as any[]) {
        if (choice.value === contextOption.currentValue) continue;
        const r = await setOption(contextOption.id, choice.value);
        dumpSetup(`context-${choice.value}`, r);
      }
      await setOption(contextOption.id, contextOption.currentValue).catch(() => {});
    } else {
      console.log("[switch:context] no context option after switching to grok-4.7");
    }
    // fast 开关:开 -> 发一个极短 prompt 看用量里模型怎么上报 -> 关
    const fastOn = await setOption("fast", "true");
    dumpSetup("fast-on", fastOn);
    await prompt("Reply with exactly: OK", "switch-fast");
    const fastOff = await setOption("fast", "false");
    dumpSetup("fast-off", fastOff);
    // 切到第三方模型(不发 prompt,避免单独计费),看配置项怎么变
    try {
      const toThird = await setOption("model", "claude-opus-5-6");
      dumpSetup("third-party", toThird);
    } catch (error) {
      console.log(`[switch:third-party] switch failed: ${String(error)}`);
      log({ dir: "local", kind: "error", scenario, label: "third-party", message: String(error) });
    }
    await setOption("model", "grok-4.6").catch(() => {});
  }

  // ---- ctx:找上下文大小的设置通道(二进制里有 meta.contextWindow 校验和 contextWindowUpdate 事件)----
  if (scenarios.has("ctx")) {
    scenario = "ctx";
    const grokMeta = (setup: Record<string, any>, id: string) =>
      ((setup.models?.availableModels ?? []) as any[]).find((m) => m.modelId === id)?._meta;
    console.log(`[ctx:baseline] grok-4.7 _meta=${JSON.stringify(grokMeta(created, "grok-4.7"))}`);
    // 候选F:session/new 直接带 _meta.contextWindow
    try {
      const second = await connection.request<Record<string, any>>("session/new", {
        cwd,
        mcpServers: [],
        _meta: { contextWindow: 500000 },
      });
      const secondId = second.sessionId as string;
      console.log(`[ctx:new-with-meta] configOptions=${JSON.stringify(second.configOptions)}`);
      console.log(
        `[ctx:new-with-meta] grok-4.7 _meta=${JSON.stringify(grokMeta(second, "grok-4.7"))}`,
      );
      console.log(`[ctx:new-with-meta] topKeys=${JSON.stringify(Object.keys(second))}`);
      log({
        dir: "in",
        kind: "response",
        method: "session/new",
        scenario,
        label: "with-meta",
        result: second,
      });
      // 在这个会话里发一个极短 prompt,看 _meta 和通知有没有 contextWindow 痕迹
      const before = updates.length;
      const result = await connection.request<Record<string, any>>("session/prompt", {
        sessionId: secondId,
        prompt: [{ type: "text", text: "Reply with exactly: OK" }],
      });
      console.log(`[ctx:new-with-meta] prompt _meta=${JSON.stringify(result._meta)}`);
      const mine = updates.slice(before);
      console.log(
        `[ctx:new-with-meta] updates=${JSON.stringify(mine.map((u) => u.update.sessionUpdate))}`,
      );
      for (const u of mine) {
        if (/context/i.test(JSON.stringify(u.update)))
          console.log(`[ctx:new-with-meta] update=${JSON.stringify(u.update)}`);
      }
      log({
        dir: "in",
        kind: "response",
        method: "session/prompt",
        scenario,
        label: "with-meta",
        result,
      });
      await connection.request("session/close", { sessionId: secondId }).catch(() => {});
    } catch (error) {
      console.log(`[ctx:new-with-meta] failed: ${String(error)}`);
    }
    // 候选A/B/C:在原会话上试 set_config_option / set_model 的 _meta.contextWindow 和 context_window 配置项
    await connection
      .request("session/set_config_option", { sessionId, configId: "model", value: "grok-4.7" })
      .catch(() => {});
    for (const [label, method, params] of [
      [
        "A-set_config_option-meta",
        "session/set_config_option",
        { sessionId, configId: "model", value: "grok-4.7", _meta: { contextWindow: 500000 } },
      ],
      [
        "B-set_model-meta",
        "session/set_model",
        { sessionId, modelId: "grok-4.7", _meta: { contextWindow: 500000 } },
      ],
      [
        "C-context_window-option",
        "session/set_config_option",
        { sessionId, configId: "context_window", value: "500000" },
      ],
    ] as const) {
      try {
        const r = await connection.request<Record<string, any>>(method, params);
        console.log(
          `[ctx:${label}] OK keys=${JSON.stringify(Object.keys(r))} ${JSON.stringify(r).slice(0, 600)}`,
        );
        log({ dir: "in", kind: "response", method, scenario, label, result: r });
      } catch (error) {
        console.log(`[ctx:${label}] failed: ${String(error)}`);
        log({ dir: "local", kind: "error", scenario, label, message: String(error) });
      }
    }
    // 试完后发一个 prompt,看 _meta / 通知是否出现 contextWindowTrace
    const before = updates.length;
    const result = await connection.request<Record<string, any>>("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "Reply with exactly: OK" }],
    });
    console.log(`[ctx:after] prompt _meta=${JSON.stringify(result._meta)}`);
    const mine = updates.slice(before);
    for (const u of mine) {
      if (/contextWindow/i.test(JSON.stringify(u.update)))
        console.log(`[ctx:after] update=${JSON.stringify(u.update)}`);
    }
    console.log(
      `[ctx:after] updateKinds=${JSON.stringify(mine.map((u) => u.update.sessionUpdate))}`,
    );
  }

  // ---- ctx2:contextWindow 语义:持久性、非法值、会话级还是全局 ----
  if (scenarios.has("ctx2")) {
    scenario = "ctx2";
    const cw = (r: Record<string, any>, id = "grok-4.7") =>
      ((r._meta?.modelState?.availableModels ?? r.models?.availableModels ?? []) as any[]).find(
        (m) => m.modelId === id,
      )?._meta?.contextWindow;
    const setModel = async (label: string, params: Record<string, unknown>) => {
      try {
        const r = await connection.request<Record<string, any>>("session/set_model", {
          sessionId,
          ...params,
        });
        console.log(
          `[ctx2:${label}] OK contextWindow=${cw(r)} currentModel=${r._meta?.modelState?.currentModelId}`,
        );
        log({
          dir: "in",
          kind: "response",
          method: "session/set_model",
          scenario,
          label,
          result: r,
        });
        return r;
      } catch (error) {
        console.log(`[ctx2:${label}] failed: ${String(error)}`);
        log({ dir: "local", kind: "error", scenario, label, message: String(error) });
        return null;
      }
    };
    await connection
      .request("session/set_config_option", { sessionId, configId: "model", value: "grok-4.7" })
      .catch(() => {});
    await setModel("select-500k", { modelId: "grok-4.7", _meta: { contextWindow: 500000 } });
    await setModel("no-meta", { modelId: "grok-4.7" });
    await setModel("invalid-999999", { modelId: "grok-4.7", _meta: { contextWindow: 999999 } });
    await setModel("string-value", { modelId: "grok-4.7", _meta: { contextWindow: "500000" } });
    await setModel("back-256k", { modelId: "grok-4.7", _meta: { contextWindow: 256000 } });
    // 新会话看选择是否全局泄漏
    try {
      const third = await connection.request<Record<string, any>>("session/new", {
        cwd,
        mcpServers: [],
      });
      console.log(
        `[ctx2:fresh-session] grok-4.7 contextWindow=${cw(third)} totalContextTokens=${((third.models?.availableModels ?? []) as any[]).find((m) => m.modelId === "grok-4.7")?._meta?.totalContextTokens}`,
      );
      await connection.request("session/close", { sessionId: third.sessionId }).catch(() => {});
    } catch (error) {
      console.log(`[ctx2:fresh-session] failed: ${String(error)}`);
    }
  }

  // ---- ctx3:fast 与 set_model 的相互作用、切模型后 fast 配置项是否还在 ----
  if (scenarios.has("ctx3")) {
    scenario = "ctx3";
    const setOption = async (configId: string, value: string) =>
      connection.request<Record<string, any>>("session/set_config_option", {
        sessionId,
        configId,
        value,
      });
    const brief = (r: Record<string, any>) =>
      JSON.stringify(
        (r.configOptions ?? []).map((o: any) => ({ id: o.id, currentValue: o.currentValue })),
      );
    const modelStateBrief = (r: Record<string, any>) => {
      const m = ((r._meta?.modelState?.availableModels ?? []) as any[]).find(
        (x) => x.modelId === r._meta?.modelState?.currentModelId,
      );
      return JSON.stringify({
        current: r._meta?.modelState?.currentModelId,
        effort: m?._meta?.reasoningEffort,
        fast: m?._meta?.modelOptions?.find((o: any) => o.id === "fast")?.currentValue,
        cw: m?._meta?.contextWindow,
      });
    };
    await setOption("model", "grok-4.7").catch(() => {});
    await setOption("fast", "true").catch(() => {});
    await setOption("reasoning_effort", "low").catch(() => {});
    console.log(
      `[ctx3:before-set_model] ${brief(await setOption("model", "grok-4.7").catch(() => ({})))}`,
    );
    // set_model 带 contextWindow,看 fast / 强度会不会被重置
    try {
      const r = await connection.request<Record<string, any>>("session/set_model", {
        sessionId,
        modelId: "grok-4.7",
        _meta: { contextWindow: 500000 },
      });
      console.log(`[ctx3:set_model] modelState=${modelStateBrief(r)}`);
    } catch (error) {
      console.log(`[ctx3:set_model] failed: ${String(error)}`);
    }
    console.log(
      `[ctx3:after-set_model] ${brief(await setOption("model", "grok-4.7").catch(() => ({})))}`,
    );
    // 切到不支持 fast 的第三方模型,看 fast 配置项是否还在、能不能设
    await setOption("model", "claude-opus-5-6").catch((e) =>
      console.log(`[ctx3:to-third] ${String(e)}`),
    );
    console.log(
      `[ctx3:third-party] ${brief(await setOption("model", "claude-opus-5-6").catch(() => ({})))}`,
    );
    try {
      const r = await setOption("fast", "true");
      console.log(`[ctx3:third-party-fast] accepted ${brief(r)}`);
    } catch (error) {
      console.log(`[ctx3:third-party-fast] rejected: ${String(error)}`);
    }
    // 切回 grok-4.7,看 fast / 强度还记不记得
    await setOption("model", "grok-4.7").catch(() => {});
    console.log(
      `[ctx3:back-to-47] ${brief(await setOption("model", "grok-4.7").catch(() => ({})))}`,
    );
    // 收尾:恢复默认
    await setOption("fast", "false").catch(() => {});
    await setOption("reasoning_effort", "xhigh").catch(() => {});
    await setOption("model", "grok-4.6").catch(() => {});
  }

  // ---- verify:用新写的解析器回放真实响应,端到端验证上下文档位 / fast 能力的读取与设置 ----
  if (scenarios.has("verify")) {
    scenario = "verify";
    const check = (label: string, ok: boolean, detail: unknown) => {
      console.log(`[verify:${label}] ${ok ? "PASS" : "FAIL"} ${JSON.stringify(detail)}`);
      log({ dir: "local", kind: "verify", scenario, label, ok, detail });
    };
    // 1. session/new 响应 → acpModelCatalog:当前模型(grok-4.6)应带 fast speeds,
    //    grok-4.7 应带 contextWindows + speeds
    const catalog = acpModelCatalog(created);
    const caps47 = catalog.models.find((m) => m.id === "grok-4.7")?.capabilities;
    const caps46 = catalog.models.find((m) => m.id === "grok-4.6")?.capabilities;
    check(
      "catalog-47",
      JSON.stringify(caps47?.contextWindows) === JSON.stringify([256000, 500000]) &&
        (caps47?.speeds?.length ?? 0) === 2,
      caps47,
    );
    check("catalog-46-speeds", (caps46?.speeds?.length ?? 0) === 2, caps46);
    check("context-size-default", acpContextSize(created) === 256000, acpContextSize(created));
    // 2. 切到 grok-4.7 + set_model _meta.contextWindow=500000 → 响应的 modelState 回灌解析器
    await connection.request("session/set_config_option", {
      sessionId,
      configId: "model",
      value: "grok-4.7",
    });
    const selected = await connection.request<Record<string, any>>("session/set_model", {
      sessionId,
      modelId: "grok-4.7",
      _meta: { contextWindow: 500000 },
    });
    const modelState = selected._meta?.modelState;
    check(
      "context-size-selected",
      acpContextSize({ models: modelState }) === 500000,
      acpContextSize({ models: modelState }),
    );
    const selectedCatalog = acpModelCatalog({
      configOptions: created.configOptions,
      models: modelState,
    });
    const selected47 = selectedCatalog.models.find((m) => m.id === "grok-4.7")?.capabilities;
    check(
      "catalog-selected",
      selected47?.contextWindow === 500000 &&
        JSON.stringify(selected47?.contextWindows) === JSON.stringify([256000, 500000]),
      selected47,
    );
    // 3. 恢复默认档(选 256000 会清除 contextWindow 字段)
    const restored = await connection.request<Record<string, any>>("session/set_model", {
      sessionId,
      modelId: "grok-4.7",
      _meta: { contextWindow: 256000 },
    });
    check(
      "context-size-restored",
      acpContextSize({ models: restored._meta?.modelState }) === 256000,
      acpContextSize({ models: restored._meta?.modelState }),
    );
    await connection
      .request("session/set_config_option", {
        sessionId,
        configId: "model",
        value: "grok-4.6",
      })
      .catch(() => {});
  }

  // ---- turn:一个极短的真实回合,看 _meta.usage 形状 ----
  if (scenarios.has("turn")) {
    await prompt("Reply with exactly: OK", "turn");
  }

  // ---- tool:迫使一次工具调用+第二次模型请求,看用量是否跨请求累加、输出走哪条通道 ----
  if (scenarios.has("tool")) {
    const { mine } = await prompt(
      "Run this shell command and show me its output: printf 'probe-1\\nprobe-2\\n'",
      "tool",
    );
    for (const u of mine.filter((x) => x.update.sessionUpdate?.startsWith("tool_call"))) {
      console.log(`[tool] ${JSON.stringify(u.update)}`);
    }
    for (const entry of permissionLog) {
      console.log(`[tool:permission] ${JSON.stringify(entry.params)}`);
    }
  }
} catch (error) {
  console.error("probe failed:", error);
  log({ dir: "local", kind: "error", message: String(error) });
  process.exitCode = 1;
} finally {
  if (sessionId !== "") {
    scenario = "cleanup";
    await tryMethod("session/delete", { sessionId }).catch(() => {});
  }
  connection.close();
}
console.log(`done. log: ${out}`);
