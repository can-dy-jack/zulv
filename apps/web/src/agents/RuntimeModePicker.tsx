import { RUNTIME_MODES, type RuntimeMode } from "@zulv/contracts";
import { ChevronDown, Lock, PenLine, ShieldOff, Zap, type LucideIcon } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Menu } from "../ui/Menu.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import styles from "./RuntimeModePicker.module.css";

const ICONS: Record<RuntimeMode, LucideIcon> = {
  "approval-required": Lock,
  "auto-accept-edits": PenLine,
  "full-access": ShieldOff,
};

/** 翻译 key 写成字面量,不在运行时拼:key 联合类型再大一点,i18next 的 `t` 类型就会实例化过深。 */
const LABELS = {
  "approval-required": "permission.approvalRequired.label",
  "auto-accept-edits": "permission.autoAcceptEdits.label",
  "full-access": "permission.fullAccess.label",
} as const;
const DESCRIPTIONS = {
  "approval-required": "permission.approvalRequired.description",
  "auto-accept-edits": "permission.autoAcceptEdits.description",
  "full-access": "permission.fullAccess.description",
} as const;

interface RuntimeModePickerProps {
  readonly value: RuntimeMode;
  readonly onChange: (mode: RuntimeMode) => void;
  /**
   * 这个 Provider 不会请求权限(pi):没有模式可言。不显示 `value`(那是别的 Provider 留下的,会误导),
   * 换成一个不能点的"直接执行",悬停说明原因。
   */
  readonly unavailable?: boolean;
  readonly disabled?: boolean;
}

/** 输入框底栏里的权限模式:受监督 / 自动接受编辑 / 完全访问。 */
export function RuntimeModePicker({
  value,
  onChange,
  unavailable = false,
  disabled = false,
}: RuntimeModePickerProps) {
  const { t } = useTranslation();
  const Icon = ICONS[value];
  if (unavailable)
    return (
      <Tooltip
        side="top"
        delayDuration={150}
        trigger={
          <span className={styles.direct} tabIndex={0} data-runtime-mode="direct">
            <Zap size={14} strokeWidth={1.75} aria-hidden />
            <span className={styles.label}>{t("permission.direct")}</span>
          </span>
        }
      >
        {t("permission.noApprovals")}
      </Tooltip>
    );
  return (
    <Menu
      align="start"
      disabled={disabled}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled}
          aria-label={t("permission.pick")}
          title={t("permission.pick")}
          data-runtime-mode={value}
        >
          <Icon
            size={14}
            strokeWidth={1.75}
            className={styles.icon}
            data-mode={value}
            aria-hidden
          />
          <span className={styles.label}>{t(LABELS[value])}</span>
          <ChevronDown size={13} strokeWidth={1.75} className={styles.chevron} aria-hidden />
        </Button>
      }
      items={RUNTIME_MODES.map((mode) => {
        const ModeIcon = ICONS[mode];
        return {
          label: t(LABELS[mode]),
          description: t(DESCRIPTIONS[mode]),
          icon: (
            <ModeIcon
              size={15}
              strokeWidth={1.75}
              className={styles.icon}
              data-mode={mode}
              aria-hidden
            />
          ),
          checked: mode === value,
          onSelect: () => onChange(mode),
        };
      })}
    />
  );
}
