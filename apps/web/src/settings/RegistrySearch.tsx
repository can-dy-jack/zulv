import type {
  AcpRegistryAgent,
  AcpRegistrySource,
  AgentInstallProgress,
  AgentList,
} from "@zulv/contracts";
import { ChevronRight, ExternalLink, Search } from "lucide-react";
import { useEffect, useState } from "react";
import {
  getAcpRegistryInstallProgress,
  prepareAcpRegistryAgent,
  searchAcpRegistry,
} from "../agents/agents.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { Button } from "../ui/Button.tsx";
import { InstallProgress } from "./InstallProgress.tsx";
import styles from "./RegistrySearch.module.css";

const DEBOUNCE_MS = 300;
const PROGRESS_POLL_MS = 400;

interface RegistrySearchProps {
  readonly list: AgentList;
  /** 已经装好、选中的 Registry agent id(向导回到这一步时显示"已选择")。 */
  readonly selectedId: string | null;
  /** 装好(或已选中的再次点击)后调用。 */
  readonly onPicked: (agent: AcpRegistryAgent) => void;
}

/**
 * ACP Registry 搜索(照 Dispatch 的 AcpRegistrySearchStep):搜索框防抖、Esc 清空;
 * 点"添加"先让服务端把 agent 装到 zulv 自己的目录,装好才进入下一步。
 */
export function RegistrySearch({ list, selectedId, onPicked }: RegistrySearchProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [agents, setAgents] = useState<ReadonlyArray<AcpRegistryAgent> | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState<string | null>(null);
  const [unverifiedToggled, setUnverifiedOpen] = useState<boolean | null>(null);
  /** 本机已有同名程序时,正在让用户选用哪份的那一条。 */
  const [choosing, setChoosing] = useState<string | null>(null);
  const [progress, setProgress] = useState<AgentInstallProgress | null>(null);
  const [preparingSource, setPreparingSource] = useState<AcpRegistrySource>("download");

  useEffect(() => {
    const timer = setTimeout(() => setSubmitted(query.trim()), query === "" ? 0 : DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let current = true;
    searchAcpRegistry(submitted, 200).then(
      (result) => {
        if (!current) return;
        setAgents(result.agents);
        setUnavailable(result.unavailable ?? null);
        setError(null);
      },
      (reason: unknown) => {
        if (!current) return;
        setAgents([]);
        setError(errorText(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [submitted]);

  // 装的时候服务端要等装完才回应,这期间隔一会儿问一次进度
  useEffect(() => {
    if (preparing === null) {
      setProgress(null);
      return;
    }
    let current = true;
    const poll = () =>
      getAcpRegistryInstallProgress(preparing).then(
        (next) => current && setProgress(next),
        () => {},
      );
    const timer = setInterval(() => void poll(), PROGRESS_POLL_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [preparing]);

  const addedCounts = new Map<string, number>();
  for (const agent of list.agents) {
    if (agent.source === "registry" && agent.base !== undefined)
      addedCounts.set(agent.base, (addedCounts.get(agent.base) ?? 0) + 1);
  }

  const pick = async (agent: AcpRegistryAgent, source?: AcpRegistrySource) => {
    if (agent.id === selectedId) return onPicked(agent);
    setError(null);
    setChoosing(null);
    setPreparingSource(source ?? "download");
    setPreparing(agent.id);
    try {
      await prepareAcpRegistryAgent(agent.id, source);
      onPicked(agent);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPreparing(null);
    }
  };

  const busy = preparing !== null;
  const verified = (agents ?? []).filter((agent) => agent.verified !== false);
  const unverified = (agents ?? []).filter((agent) => agent.verified === false);
  // 没有已验证的命中又在搜东西时,直接展开,免得把用户搜到的结果藏起来
  const unverifiedOpen = unverifiedToggled ?? (submitted !== "" && verified.length === 0);

  const renderRow = (agent: AcpRegistryAgent) => {
    const count = addedCounts.get(agent.id) ?? 0;
    const already = count > 0;

    const selected = agent.id === selectedId;
    const about = agent.website ?? agent.repository;
    const working = preparing === agent.id;
    return (
      <div key={agent.id} className={styles.item}>
        <article className={styles.row} data-registry-agent={agent.id}>
          <ProviderIcon agent={{ id: agent.id, name: agent.name, command: [] }} size="md" />
          <div className={styles.text}>
            <span className={styles.nameRow}>
              <span className={styles.name}>{agent.name}</span>
              {already && (
                <span className={styles.addedTag}>
                  {count > 1
                    ? t("agents.wizard.registry.addedCount", { count })
                    : t("agents.wizard.registry.added")}
                </span>
              )}
            </span>
            {working ? (
              <InstallProgress
                progress={
                  progress ?? {
                    phase:
                      preparingSource === "local"
                        ? "verifying"
                        : agent.distribution === "binary"
                          ? "downloading"
                          : "installing",
                    received: 0,
                  }
                }
              />
            ) : (
              <span className={styles.description} title={agent.description}>
                {agent.description || agent.package}
              </span>
            )}
            {agent.supported === false && (
              <span
                className={styles.source}
                data-registry-source="unsupported"
                title={agent.unavailable ?? undefined}
              >
                {agent.unavailable != null
                  ? t("agents.wizard.registry.unsupportedWithReason", {
                      reason: agent.unavailable,
                    })
                  : t("agents.wizard.registry.unsupportedHint")}
              </span>
            )}
            {!working && agent.supported !== false && agent.local !== undefined && (
              <span className={styles.source} data-registry-source="local">
                {t("agents.wizard.registry.localFound", { command: agent.local.command })}
              </span>
            )}
            {!working &&
              agent.supported !== false &&
              agent.distribution === "binary" &&
              agent.local === undefined && (
                <span className={styles.source} data-registry-source="binary">
                  {agent.downloadHost === undefined || agent.downloadHost === ""
                    ? t("agents.wizard.registry.binary")
                    : t(
                        agent.noChecksum === true
                          ? "agents.wizard.registry.binaryFromUnchecked"
                          : "agents.wizard.registry.binaryFrom",
                        { host: agent.downloadHost },
                      )}
                </span>
              )}
          </div>
          {about !== null && (
            <a
              className={styles.about}
              href={about}
              target="_blank"
              rel="noreferrer"
              aria-label={t("agents.wizard.registry.about", { name: agent.name })}
              title={t("agents.wizard.registry.about", { name: agent.name })}
            >
              <ExternalLink size={13} strokeWidth={1.75} aria-hidden />
            </a>
          )}
          <Button
            size="xs"
            variant={preparing === agent.id ? "primary" : "outline"}
            disabled={
              agent.supported === false ||
              (agent.unavailable ?? unavailable) != null ||
              (busy && preparing !== agent.id)
            }
            onClick={() => {
              // 已有实例时直接复用现有安装快照,不再弹本机/下载二选一;首次添加且本机有程序时才让用户选
              if (!already && agent.local !== undefined && !selected)
                setChoosing(choosing === agent.id ? null : agent.id);
              else void pick(agent);
            }}
          >
            {agent.supported === false
              ? t("agents.wizard.registry.unsupported")
              : preparing === agent.id
                ? t("agents.wizard.registry.preparing")
                : selected
                  ? t("agents.wizard.registry.selected")
                  : already
                    ? t("agents.wizard.registry.addAnother")
                    : t("agents.wizard.registry.add")}
          </Button>
        </article>
        {choosing === agent.id && agent.local !== undefined && (
          <div className={styles.choice} data-registry-local-choice={agent.id}>
            <div className={styles.choiceTitle}>
              {t("agents.wizard.registry.localTitle", { command: agent.local.command })}
            </div>
            <code className={styles.choicePath}>{agent.local.path}</code>
            <p className={styles.choiceHint}>{t("agents.wizard.registry.localHint")}</p>
            <div className={styles.choiceActions}>
              <Button size="xs" variant="primary" onClick={() => void pick(agent, "local")}>
                {t("agents.wizard.registry.useLocal")}
              </Button>
              <Button size="xs" variant="outline" onClick={() => void pick(agent, "download")}>
                {t("agents.wizard.registry.downloadInstead")}
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setChoosing(null)}>
                {t("common.cancel")}
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <section className={styles.root} data-registry-search>
      <label className={styles.search}>
        <Search size={14} strokeWidth={1.75} aria-hidden />
        <input
          role="searchbox"
          aria-label={t("agents.wizard.registry.search")}
          placeholder={t("agents.wizard.registry.search")}
          value={query}
          disabled={busy}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || query === "" || event.nativeEvent.isComposing) return;
            event.stopPropagation();
            setQuery("");
          }}
        />
      </label>
      {unavailable !== null && (
        <div className={styles.notice}>
          {t("agents.wizard.registry.unavailable", { reason: unavailable })}
        </div>
      )}
      {error !== null && <div className="form-error">{error}</div>}
      <div className={styles.results}>
        {agents === null ? (
          <div className={styles.empty}>{t("agents.wizard.registry.searching")}</div>
        ) : agents.length === 0 ? (
          <div className={styles.empty}>{t("agents.wizard.registry.empty")}</div>
        ) : (
          <>
            {verified.length === 0 ? (
              <div className={styles.empty}>{t("agents.wizard.registry.noVerified")}</div>
            ) : (
              verified.map(renderRow)
            )}
            {unverified.length > 0 && (
              <section className={styles.unverified} data-registry-unverified>
                <button
                  type="button"
                  className={styles.unverifiedToggle}
                  aria-expanded={unverifiedOpen}
                  onClick={() => setUnverifiedOpen(!unverifiedOpen)}
                >
                  <ChevronRight
                    size={13}
                    strokeWidth={1.75}
                    className={styles.chevron}
                    aria-hidden
                  />
                  {t("agents.wizard.registry.unverified", { count: unverified.length })}
                </button>
                {unverifiedOpen && (
                  <>
                    <p className={styles.unverifiedHint}>
                      {t("agents.wizard.registry.unverifiedHint")}
                    </p>
                    {unverified.map(renderRow)}
                  </>
                )}
              </section>
            )}
          </>
        )}
      </div>
    </section>
  );
}
