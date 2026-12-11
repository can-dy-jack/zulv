import type { AcpRegistryAgent, AgentList } from "@zulv/contracts";
import { ExternalLink, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { prepareAcpRegistryAgent, searchAcpRegistry } from "../agents/agents.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { Button } from "../ui/Button.tsx";
import styles from "./RegistrySearch.module.css";

const DEBOUNCE_MS = 300;
/** ACP 官方对 Registry 的说明。 */
const REGISTRY_DOCS_URL = "https://agentclientprotocol.com/get-started/registry";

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

  useEffect(() => {
    const timer = setTimeout(() => setSubmitted(query.trim()), query === "" ? 0 : DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let current = true;
    searchAcpRegistry(submitted).then(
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
  return (
    <section className={styles.root} data-registry-search>
      <div className={styles.divider}>
        <span className={styles.dividerLabel}>
          <span>{t("agents.wizard.registry.divider")}</span>
          <a
            className={styles.docs}
            href={REGISTRY_DOCS_URL}
            target="_blank"
            rel="noreferrer"
            aria-label={t("agents.wizard.registry.docs")}
            title={t("agents.wizard.registry.docs")}
            data-registry-docs
          >
            <ExternalLink size={12} strokeWidth={1.75} aria-hidden />
          </a>
        </span>
      </div>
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
          agents.map((agent) => {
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
                  disabled={already || unavailable !== null || (busy && preparing !== agent.id)}
                  onClick={() => void pick(agent)}
                >
                  {already
                    ? t("agents.wizard.registry.added")
                    : preparing === agent.id
                      ? t("agents.wizard.registry.preparing")
                      : selected
                        ? t("agents.wizard.registry.selected")
                        : t("agents.wizard.registry.add")}
                </Button>
              </article>
            );
          })
        )}
      </div>
    </section>
  );
}
