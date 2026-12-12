import type {
  AgentAuthMethod,
  AgentAuthResponse,
  AgentAuthState,
  AgentInfo,
} from "@zulv/contracts";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  cancelAgentAuth,
  checkAgents,
  getAgentAuth,
  logoutAgent,
  refreshAgents,
  respondAgentAuth,
  startAgentAuth,
} from "../agents/agents.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { Button } from "../ui/Button.tsx";
import { Select } from "../ui/Select.tsx";
import styles from "./AgentAuthSection.module.css";
import { SettingsRow } from "./primitives.tsx";

const AuthTerminal = lazy(() => import("./AuthTerminal.tsx"));

const POLL_MS = 600;
const POLL_TERMINAL_MS = 250;
const ACTIVE = new Set(["starting", "waiting", "verifying"]);

/** 取登录状态;进行中的登录靠轮询拿进度(终端交互更勤一点,回显才不显得慢)。 */
function useAgentAuth(agentId: string, reloadKey: unknown) {
  const [state, setState] = useState<AgentAuthState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  const load = useCallback(() => {
    getAgentAuth(agentId).then(
      (next) => {
        if (!alive.current) return;
        setState(next);
        setError(null);
      },
      (reason: unknown) => alive.current && setError(errorText(reason)),
    );
  }, [agentId]);

  useEffect(() => {
    alive.current = true;
    setState(null);
    setError(null);
    load();
    return () => {
      alive.current = false;
    };
  }, [load, reloadKey]);

  const active = state !== null && ACTIVE.has(state.phase);
  const terminal = state?.interaction?.type === "terminal";
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(load, terminal ? POLL_TERMINAL_MS : POLL_MS);
    return () => clearInterval(timer);
  }, [active, terminal, load]);

  // 登录成功后 Provider 的登录状态变了,让列表跟着刷新
  const phase = state?.phase;
  useEffect(() => {
    if (phase === "succeeded") void refreshAgents();
  }, [phase]);

  return { state, setState, error, setError, load };
}

interface AgentAuthSectionProps {
  readonly agent: AgentInfo;
}

/**
 * 账号(照 Dispatch 的 ProviderAuthenticationSection):读 Provider 声明的登录方式,
 * 在应用内完成登录 —— agent 自己登录(可能要在浏览器里确认一个链接)、在终端里跑它的登录命令、
 * 或填环境变量后验证。详情页和添加向导的最后一步共用。
 */
export function AgentAuthSection({ agent }: AgentAuthSectionProps) {
  const { t } = useTranslation();
  const { state, setState, error, setError, load } = useAgentAuth(agent.id, agent.installed);
  const [picked, setPicked] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [checking, setChecking] = useState(false);
  const queue = useRef(Promise.resolve());
  const checkedFor = useRef<string | null>(null);

  // 登录状态还不知道(只做过浅检查)时先确认一次,否则已登录的也会被当成没登录
  const unknown = agent.auth === "unknown";
  useEffect(() => {
    if (!unknown || !agent.installed || !agent.enabled || agent.kind !== "acp") return;
    if (checkedFor.current === agent.id) return;
    checkedFor.current = agent.id;
    setChecking(true);
    checkAgents(agent.id)
      .catch(() => {})
      .finally(() => setChecking(false));
  }, [unknown, agent.id, agent.installed, agent.enabled, agent.kind]);

  if (agent.kind !== "acp" || state?.supported === false) return null;

  const run = async (action: Promise<AgentAuthState>) => {
    setPending(true);
    setError(null);
    try {
      setState(await action);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPending(false);
    }
  };

  const methods = state?.methods ?? [];
  const method: AgentAuthMethod | undefined =
    methods.find((candidate) => candidate.id === picked) ?? methods[0];
  const active = state !== null && ACTIVE.has(state.phase);
  const signedIn = agent.auth === "authenticated";
  const signedOut = agent.auth === "unauthenticated";
  const interaction = state?.interaction ?? null;

  // 终端输入按顺序一个个送回服务端;走丢了(登录刚结束)就算了
  const sendTerminal = (response: AgentAuthResponse) => {
    if (state?.flowId == null || interaction?.type !== "terminal") return;
    const { flowId } = state;
    const interactionId = interaction.id;
    queue.current = queue.current.then(() =>
      respondAgentAuth(agent.id, flowId, interactionId, response).then(
        () => void setTimeout(load, 60),
        () => {},
      ),
    );
  };

  const description = !agent.installed
    ? t("agents.auth.notInstalled")
    : state === null
      ? error === null
        ? t("agents.auth.discovering")
        : t("agents.auth.loadFailed")
      : active
        ? state.phase === "starting"
          ? t("agents.auth.starting")
          : state.phase === "verifying"
            ? t("agents.auth.verifying")
            : interaction?.type === "terminal"
              ? t("agents.auth.waitingTerminal")
              : interaction?.type === "browser"
                ? t("agents.auth.waitingConsent")
                : t("agents.auth.waitingBrowser")
        : signedIn
          ? agent.account === undefined
            ? t("agents.auth.signedIn")
            : t("agents.auth.signedInAs", {
                account:
                  agent.account.detail === undefined
                    ? agent.account.label
                    : `${agent.account.label} (${agent.account.detail})`,
              })
          : !signedOut
            ? checking
              ? t("agents.auth.checking")
              : methods.length > 0
                ? t("agents.auth.unknownSignInHint")
                : t("agents.auth.unknownHint")
            : methods.length === 0
              ? t("agents.auth.noMethods")
              : method?.type === "env_var"
                ? t("agents.auth.envHint", {
                    names: (method.envVars ?? []).map((variable) => variable.name).join(", "),
                  })
                : t("agents.auth.signInHint");

  const failure = state?.phase === "failed" ? state.message : null;
  const terminalMethod = methods.find((candidate) => candidate.type === "terminal");
  // 有的 Provider 自己去开浏览器,开不出来时界面什么都看不到;有终端方式就给个出路
  const canSwitchToTerminal =
    state !== null &&
    state.phase === "waiting" &&
    interaction?.type !== "terminal" &&
    terminalMethod !== undefined;

  let control = null;
  if (agent.installed) {
    if (state === null) {
      if (error !== null)
        control = (
          <Button size="sm" onClick={load}>
            {t("common.retry")}
          </Button>
        );
    } else if (active) {
      control = (
        <div className={styles.control}>
          {canSwitchToTerminal && (
            <Button
              size="sm"
              disabled={pending}
              onClick={() =>
                void run(
                  cancelAgentAuth(agent.id).then(() => startAgentAuth(agent.id, terminalMethod.id)),
                )
              }
            >
              {t("agents.auth.useTerminal")}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => void run(cancelAgentAuth(agent.id))}>
            {t("common.cancel")}
          </Button>
        </div>
      );
    } else if (signedIn) {
      control = state.canLogout ? (
        <Button size="sm" disabled={pending} onClick={() => void run(logoutAgent(agent.id))}>
          {t("agents.auth.signOut")}
        </Button>
      ) : undefined;
    } else if (method !== undefined) {
      control = (
        <div className={styles.control}>
          {methods.length > 1 && (
            <Select
              label={t("agents.auth.method")}
              value={method.id}
              options={methods.map((candidate) => ({ value: candidate.id, label: candidate.name }))}
              onChange={setPicked}
            />
          )}
          <Button
            size="sm"
            variant="primary"
            disabled={pending || checking}
            onClick={() => void run(startAgentAuth(agent.id, method.id))}
          >
            {method.type === "env_var" ? t("agents.auth.verify") : t("agents.auth.signIn")}
          </Button>
        </div>
      );
    }
  }

  const docs = agent.setup?.documentationUrl;
  return (
    <SettingsRow title={t("agents.auth.title")} description={description} control={control}>
      <div className={styles.body} data-agent-auth={state?.phase ?? "loading"}>
        {interaction?.type === "browser" && (
          <div className={styles.browser}>
            {interaction.message !== "" && <p>{interaction.message}</p>}
            <code className={styles.url}>{interaction.url}</code>
            <div className={styles.actions}>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  window.open(interaction.url, "_blank", "noopener,noreferrer");
                  void run(
                    respondAgentAuth(agent.id, state?.flowId ?? "", interaction.id, {
                      type: "browser",
                      action: "accept",
                    }),
                  );
                }}
              >
                {t("agents.auth.openAndContinue")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void run(
                    respondAgentAuth(agent.id, state?.flowId ?? "", interaction.id, {
                      type: "browser",
                      action: "decline",
                    }),
                  )
                }
              >
                {t("agents.auth.decline")}
              </Button>
            </div>
          </div>
        )}
        {interaction?.type === "terminal" && (
          <Suspense fallback={<div className={styles.hint}>{t("common.loading")}</div>}>
            <AuthTerminal
              key={state?.flowId ?? "terminal"}
              output={interaction.output}
              outputOffset={interaction.outputOffset}
              onInput={(data) => sendTerminal({ type: "terminal", data })}
              onResize={(cols, rows) => sendTerminal({ type: "terminal", cols, rows })}
            />
          </Suspense>
        )}
        {!active && method?.type === "env_var" && method.link !== undefined && !signedIn && (
          <a className={styles.link} href={method.link} target="_blank" rel="noreferrer">
            {t("agents.auth.getCredentials")}
          </a>
        )}
        {!active && signedOut && agent.installed && methods.length === 0 && docs !== undefined && (
          <a className={styles.link} href={docs} target="_blank" rel="noreferrer">
            {t("agents.install.docs")}
          </a>
        )}
        {(failure ?? error) !== null && (
          <div className="form-error" role="alert">
            {failure ?? error}
          </div>
        )}
      </div>
    </SettingsRow>
  );
}
