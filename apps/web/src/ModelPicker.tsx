import type { AgentModel } from "@zulv/contracts";
import { ChevronDown, Cpu, Settings2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "./i18n/index.ts";
import styles from "./ModelPicker.module.css";
import { openSettings } from "./settings/openSettings.ts";
import { Button } from "./ui/Button.tsx";
import { PickerList, type PickerItem } from "./ui/PickerList.tsx";
import { Popover } from "./ui/Popover.tsx";

const ICON = { size: 14, strokeWidth: 1.75, "aria-hidden": true } as const;

interface ModelPickerProps {
  /** 这个 provider 里用户挑出来、对话里可选的模型(在设置里管理)。 */
  readonly models: ReadonlyArray<AgentModel>;
  /** 选中的模型 id;null = 用 provider 自己的默认。 */
  readonly value: string | null;
  readonly onChange: (modelId: string | null) => void;
  /** 线程已经开始后只能换成具体的模型,回不到"默认":不给默认这一项。 */
  readonly allowDefault?: boolean;
  readonly disabled?: boolean;
  /** admin 才能去设置里管理模型。 */
  readonly canManage: boolean;
}

/**
 * 输入框里的模型选择(新线程里选,线程开始后也能换,下一回合起生效)。
 * 列表是设置里挑好的那一部分,不会在这里去问 provider。
 */
export function ModelPicker({
  models,
  value,
  onChange,
  allowDefault = true,
  disabled = false,
  canManage,
}: ModelPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const current = value === null ? undefined : models.find((model) => model.id === value);

  const pick = (modelId: string | null) => () => {
    setOpen(false);
    onChange(modelId);
  };
  const items: PickerItem[] = [
    ...(allowDefault
      ? [
          {
            id: "default",
            label: t("model.default"),
            icon: <Cpu {...ICON} />,
            selected: value === null,
            detail: t("model.defaultDetail"),
            onSelect: pick(null),
          },
        ]
      : []),
    ...models.map((model) => ({
      id: model.id,
      label: model.name,
      selected: model.id === value,
      ...(model.description === undefined ? {} : { detail: model.description }),
      onSelect: pick(model.id),
    })),
    ...(canManage
      ? [
          {
            id: "manage-models",
            label: t("model.manage"),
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
      onOpenChange={setOpen}
      trigger={
        <Button
          variant="ghost"
          size="xs"
          disabled={disabled}
          aria-label={t("model.pick")}
          title={t("model.pick")}
          data-model-picker
        >
          <span className={styles.label}>
            {value === null ? t("model.default") : (current?.name ?? value)}
          </span>
          <ChevronDown size={12} strokeWidth={1.75} aria-hidden />
        </Button>
      }
    >
      <PickerList items={items} placeholder={t("model.search")} emptyText={t("model.none")} />
    </Popover>
  );
}
