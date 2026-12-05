import type { AgentList } from "@zulv/contracts";
import { Bot, ChevronDown, Lock, Settings2 } from "lucide-react";
import { useState } from "react";
import styles from "./AgentPicker.module.css";
import { refreshAgents } from "./agents.ts";
import { useTranslation } from "./i18n/index.ts";
import { openSettings } from "./settings/openSettings.ts";
import { Button } from "./ui/Button.tsx";
import { PickerList, type PickerItem } from "./ui/PickerList.tsx";
import { Popover } from "./ui/Popover.tsx";

const ICON = { size: 14, strokeWidth: 1.75, "aria-hidden": true } as const;

interface AgentPickerProps {
  readonly agents: AgentList | null;
  readonly value: string | null;
  readonly onChange: (agentId: string) => void;
  /** admin 才能管理(添加、删除)agent。 */
  readonly canManage: boolean;
}

/** 新线程输入框里的 agent 选择:带搜索的浮层,没装的 agent 灰掉并说明原因。 */
export function AgentPicker({ agents, value, onChange, canManage }: AgentPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const current = agents?.agents.find((agent) => agent.id === value);
  const items: PickerItem[] = [
    ...(agents?.agents ?? []).map((agent) => ({
      id: agent.id,
      label: agent.name,
      icon: <Bot {...ICON} />,
      selected: agent.id === value,
      disabled: !agent.available,
      ...(agent.available ? {} : { detail: t("agent.notInstalled") }),
      onSelect: () => {
        setOpen(false);
        onChange(agent.id);
      },
    })),
    ...(canManage
      ? [
          {
            id: "manage-agents",
            label: t("agent.manage"),
            icon: <Settings2 {...ICON} />,
            onSelect: () => {
              setOpen(false);
              openSettings("agents");
            },
          },
        ]
      : []),
  ];

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void refreshAgents();
      }}
      trigger={
        <Button variant="ghost" size="xs" aria-label={t("agent.pick")} title={t("agent.pick")}>
          <Bot {...ICON} />
          {current?.name ?? t("agent.label")}
          <ChevronDown size={12} strokeWidth={1.75} aria-hidden />
        </Button>
      }
    >
      <PickerList items={items} placeholder={t("agent.search")} emptyText={t("agent.empty")} />
    </Popover>
  );
}

interface AgentBadgeProps {
  /** 线程用的 agent 的名字;已被删除时为 null。 */
  readonly name: string | null;
}

/** 线程里只读显示锁定的 agent。 */
export function AgentBadge({ name }: AgentBadgeProps) {
  const { t } = useTranslation();
  return (
    <span
      className={styles.badge}
      data-missing={name === null ? "" : undefined}
      title={t("agent.locked")}
    >
      <Lock size={11} strokeWidth={1.75} aria-hidden />
      {name ?? t("agent.removedShort")}
    </span>
  );
}
