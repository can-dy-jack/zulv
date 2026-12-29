import { RUNTIME_MODES, type RuntimeMode } from "@zulv/contracts";
import type { KubaiIconComponent } from "kubai-icons-react";
import Lock from "kubai-icons-react/line/icons/lock";
import PenLine from "kubai-icons-react/line/icons/pencil-line";
import ShieldOff from "kubai-icons-react/line/icons/shield-off";
import Sparkles from "kubai-icons-react/line/icons/sparkles";
import Zap from "kubai-icons-react/line/icons/zap";
import { ChevronDown } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Menu } from "../ui/Menu.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import styles from "./RuntimeModePicker.module.css";

const ICONS: Record<RuntimeMode, KubaiIconComponent> = {
  "approval-required": Lock,
  "auto-accept-edits": PenLine,
  "smart-approve": Sparkles,
  "full-access": ShieldOff,
};

/** 翻译 key 写成字面量,不在运行时拼:key 联合类型再大一点,i18next 的 `t` 类型就会实例化过深。 */
const LABELS = {
  "approval-required": "permission.approvalRequired.label",
  "auto-accept-edits": "permission.autoAcceptEdits.label",
  "smart-approve": "permission.smartApprove.label",
  "full-access": "permission.fullAccess.label",
} as const;
const DESCRIPTIONS = {
  "approval-required": "permission.approvalRequired.description",
  "auto-accept-edits": "permission.autoAcceptEdits.description",
  "smart-approve": "permission.smartApprove.description",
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
  /**
   * Provider 是否声明了 smart-approve 原生模式(学到的能力,开过会话才知道)。
   * 只有明确支持才提供这一档;当前值已经是 smart-approve 时触发器照常显示。
   */
  readonly smartApprove?: boolean;
}

/** 输入框底栏里的权限模式:受监督 / 自动接受编辑 / 智能审批(支持的 Provider 才有)/ 完全访问。 */
export function RuntimeModePicker({
  value,
  onChange,
  unavailable = false,
  disabled = false,
  smartApprove = false,
}: RuntimeModePickerProps) {
  const { t } = useTranslation();
  const Icon = ICONS[value];
  if (unavailable)
    return (
      <Tooltip
        side="top"
        delayDuration={150}
        trigger={
          <span
            className={styles.direct}
            tabIndex={0}
            data-runtime-mode="direct"
            aria-label={t("permission.direct")}
          >
            <Zap size={14} strokeWidth={1.75} trigger="none" />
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
          title={`${t(LABELS[value])} · ${t("permission.pick")}`}
          data-runtime-mode={value}
        >
          <Icon
            size={14}
            strokeWidth={1.75}
            className={styles.icon}
            data-mode={value}
            trigger="auto"
          />
          <span className={styles.label}>{t(LABELS[value])}</span>
          <ChevronDown size={13} strokeWidth={1.75} className={styles.chevron} aria-hidden />
        </Button>
      }
      items={RUNTIME_MODES.filter((mode) => mode !== "smart-approve" || smartApprove).map(
        (mode) => {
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
                trigger="auto"
              />
            ),
            checked: mode === value,
            onSelect: () => onChange(mode),
          };
        },
      )}
    />
  );
}
