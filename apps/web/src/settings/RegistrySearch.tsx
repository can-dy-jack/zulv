import type { AcpRegistryAgent, AgentList } from "@zulv/contracts";
import { ChevronRight, ExternalLink, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { prepareAcpRegistryAgent, searchAcpRegistry } from "../agents/agents.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { Button } from "../ui/Button.tsx";
import styles from "./RegistrySearch.module.css";

const DEBOUNCE_MS = 300;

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

  const added = new Set(
    list.agents.filter((agent) => agent.source === "registry").map((agent) => agent.base),
  );

  const pick = async (agent: AcpRegistryAgent) => {
    if (agent.id === selectedId) return onPicked(agent);
    setError(null);
    setPreparing(agent.id);
    try {
      await prepareAcpRegistryAgent(agent.id);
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
    const already = added.has(agent.id);

    const selected = agent.id === selectedId;
    const about = agent.website ?? agent.repository;
    return (
      <article key={agent.id} className={styles.row} data-registry-agent={agent.id}>
        <ProviderIcon agent={{ id: agent.id, name: agent.name, command: [] }} size="md" />
        <div className={styles.text}>
          <span className={styles.name}>{agent.name}</span>
          <span className={styles.description} title={agent.description}>
            {agent.description || agent.package}
          </span>
          {agent.supported === false && (
            <span className={styles.source} data-registry-source="unsupported">
              {t("agents.wizard.registry.unsupportedHint")}
            </span>
          )}
          {agent.supported !== false && agent.distribution === "binary" && (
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
            already ||
            agent.supported === false ||
            (agent.unavailable ?? unavailable) != null ||
            (busy && preparing !== agent.id)
          }
          onClick={() => void pick(agent)}
        >
          {already
            ? t("agents.wizard.registry.added")
            : agent.supported === false
              ? t("agents.wizard.registry.unsupported")
              : preparing === agent.id
                ? t("agents.wizard.registry.preparing")
                : selected
                  ? t("agents.wizard.registry.selected")
                  : t("agents.wizard.registry.add")}
        </Button>
      </article>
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
