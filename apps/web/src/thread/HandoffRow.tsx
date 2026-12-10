import type { AgentInfo, TurnItem } from "@zulv/contracts";
import { ArrowRight, ArrowRightLeft } from "lucide-react";
import { Fragment } from "react";
import { useAgents } from "../agents/agents.ts";
import { thinkingLevelLabel } from "../agents/modelInfo.ts";
import { useTranslation } from "../i18n/index.ts";
import { itemText } from "../i18n/messages.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import styles from "./HandoffRow.module.css";
import type { RunEndpoint, RunResponder } from "./timelineRows.ts";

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

/**
 * 回复顶部左侧的 Provider 图标(照设计稿:宽的时候悬在正文左边的留白里,和"工作了 xx"/回复第一行对齐),
 * 悬停显示这一轮用的模型和思考强度。数据是 run 开始时记下的,中途换了也对得上。
 * 用默认模型时写会话报告的实际模型,不知道才写"默认模型";强度不知道就不写。
 */
export function ResponderRow({ responder }: { readonly responder: RunResponder }) {
  const { t } = useTranslation();
  const list = useAgents();
  const found = list?.agents.find((candidate) => candidate.id === responder.agentId);
  const agent: Pick<AgentInfo, "id" | "name" | "command"> = found ?? {
    id: responder.agentId,
    name: responder.agentId,
    command: [],
  };
  const modelId = responder.modelId ?? responder.defaultModelId;
  const model =
    modelId === null
      ? undefined
      : (found?.models.find((candidate) => candidate.id === modelId) ??
        (found?.defaultModel?.id === modelId ? found.defaultModel : undefined));
  const modelLabel = model?.name ?? modelId ?? t("model.default");
  const level = responder.thinkingLevel;
  const levelLabel =
    level === null
      ? null
      : thinkingLevelLabel(
          model?.capabilities?.thinkingLevels?.find((entry) => entry.id === level) ?? { id: level },
          t,
        );
  const label = [
    agent.name,
    modelLabel,
    ...(levelLabel === null ? [] : [t("timeline.responderThinking", { level: levelLabel })]),
  ].join(" · ");
  return (
    <div className={styles.responder} data-responder>
      <Tooltip
        side="top"
        sideOffset={6}
        trigger={
          <span className={styles.responderIcon} role="img" aria-label={label}>
            <ProviderIcon agent={agent} size="md" />
          </span>
        }
      >
        <span className={styles.responderTip}>
          <span className={styles.responderModel}>{modelLabel}</span>
          {levelLabel !== null && <span className={styles.responderLevel}>{levelLabel}</span>}
        </span>
      </Tooltip>
    </div>
  );
}
