import type { AgentInfo, TurnItem } from "@zulv/contracts";
import { ArrowRight, ArrowRightLeft } from "lucide-react";
import { Fragment } from "react";
import { useAgents } from "../agents/agents.ts";
import { useTranslation } from "../i18n/index.ts";
import { itemText } from "../i18n/messages.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import styles from "./HandoffRow.module.css";
import type { RunEndpoint } from "./timelineRows.ts";

function useEndpoint() {
  const { t } = useTranslation();
  const list = useAgents();
  return (endpoint: RunEndpoint) => {
    const found = list?.agents.find((candidate) => candidate.id === endpoint.agentId);
    const agent: Pick<AgentInfo, "id" | "name" | "command"> = found ?? {
      id: endpoint.agentId,
      name: endpoint.agentId,
      command: [],
    };
    const model =
      endpoint.modelId === null
        ? undefined
        : (found?.models.find((candidate) => candidate.id === endpoint.modelId)?.name ??
          endpoint.modelId);
    return {
      agent,
      /** 默认模型没有名字:handoff 里用 Provider 的名字代替,同一个 Provider 里换模型时才写"默认模型"。 */
      label: model ?? agent.name,
      modelLabel: model ?? t("model.default"),
    };
  };
}

/** 换了 Provider 之后,带着此前的对话开新会话:一条分隔线,写明从哪个 Provider/模型换到哪个(照 Dispatch 的 HandoffRow)。 */
export function HandoffRow({
  item,
  from,
  to,
}: {
  readonly item: TurnItem;
  readonly from: RunEndpoint;
  readonly to: RunEndpoint;
}) {
  const { t } = useTranslation();
  const describe = useEndpoint();
  const endpoints = [describe(from), describe(to)];
  return (
    <div className={styles.root} title={itemText(item)} data-handoff>
      <span className={styles.line}>
        <ArrowRightLeft size={13} strokeWidth={1.75} aria-hidden />
        <span className={styles.label}>{t("timeline.handoff")}</span>
        {endpoints.map(({ agent, label }, index) => (
          <Fragment key={index}>
            {index > 0 && <ArrowRight size={13} strokeWidth={1.75} aria-hidden />}
            <span className={styles.endpoint} title={agent.name}>
              <ProviderIcon agent={agent} />
              <span className={styles.name}>{label}</span>
            </span>
          </Fragment>
        ))}
      </span>
    </div>
  );
}

/** 同一个 Provider 里换了模型:一条"旧模型 → 新模型"的分隔线,放在换了之后的第一条消息上面。 */
export function ModelSwitchRow({
  from,
  to,
}: {
  readonly from: RunEndpoint;
  readonly to: RunEndpoint;
}) {
  const describe = useEndpoint();
  return (
    <div className={styles.root} data-model-switch>
      <span className={styles.line}>
        <span className={styles.name}>{describe(from).modelLabel}</span>
        <ArrowRight size={13} strokeWidth={1.75} aria-hidden />
        <span className={styles.name}>{describe(to).modelLabel}</span>
      </span>
    </div>
  );
}
