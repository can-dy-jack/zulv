import type { AgentIsolationInfo, AgentProfile, AgentProfileMode } from "@zulv/contracts";
import { useTranslation } from "../i18n/index.ts";
import { Switch } from "../ui/Switch.tsx";
import type { ProfileProblem } from "./addProvider.ts";
import styles from "./ProfileEditor.module.css";

interface ProfileEditorProps {
  readonly isolation: AgentIsolationInfo | undefined;
  readonly value: AgentProfile;
  readonly onChange: (next: AgentProfile) => void;
  /** 内置默认槽不能选 managed(防止重置默认槽误删凭据),只提供 default 和 custom。 */
  readonly allowManaged?: boolean;
  /** 是否在向导里添加第二份实例:用来决定"推荐"徽章与不支持隔离时的提示。 */
  readonly isExtraInstance?: boolean;
  /** 详情页展示实际生效路径。 */
  readonly resolvedPath?: string;
  readonly problem?: ProfileProblem | null;
  readonly showProblem?: boolean;
  readonly disabled?: boolean;
}

/**
 * 账号配置目录隔离编辑器(供添加向导第二步与设置详情页共用):
 * 支持隔离的 Provider 提供「独立账号 / 使用已有目录 / 默认目录」及「共享默认配置」开关;
 * 不支持的 Provider 在添加额外实例时诚实提示改用环境变量。
 */
export function ProfileEditor({
  isolation,
  value,
  onChange,
  allowManaged = true,
  isExtraInstance = false,
  resolvedPath,
  problem = null,
  showProblem = false,
  disabled = false,
}: ProfileEditorProps) {
  const { t } = useTranslation();

  if (isolation?.supported !== true) {
    if (!isExtraInstance) return null;
    return (
      <div className={styles.notice} data-profile-unsupported>
        {t("agents.profile.unsupportedHint")}
      </div>
    );
  }

  const envVar = isolation.envVar ?? "";
  const defaultDir = isolation.defaultDir ?? "";
  const customPlaceholder = defaultDir === "" ? "~/.agent-work" : `${defaultDir}-work`;

  const selectMode = (mode: AgentProfileMode) => {
    if (mode === "default") {
      onChange({ mode: "default" });
      return;
    }
    const share =
      isolation.canShareConfig && (value.mode === "default" ? true : value.shareConfig === true);
    if (mode === "managed") {
      onChange({ mode: "managed", ...(share ? { shareConfig: true } : {}) });
      return;
    }
    onChange({
      mode: "custom",
      path: value.path ?? "",
      ...(share ? { shareConfig: true } : {}),
    });
  };

  const modes: ReadonlyArray<{
    readonly mode: AgentProfileMode;
    readonly title: string;
    readonly desc: string;
    readonly recommended?: boolean;
  }> = [
    ...(allowManaged
      ? [
          {
            mode: "managed" as const,
            title: t("agents.profile.modeManaged"),
            desc: t("agents.profile.modeManagedDesc"),
            recommended: isExtraInstance,
          },
        ]
      : []),
    {
      mode: "custom" as const,
      title: t("agents.profile.modeCustom"),
      desc: t("agents.profile.modeCustomDesc", { dir: customPlaceholder }),
    },
    {
      mode: "default" as const,
      title: t("agents.profile.modeDefault"),
      desc: t("agents.profile.modeDefaultDesc", { dir: defaultDir || "~" }),
    },
  ];

  return (
    <div className={styles.root} data-profile-editor>
      <div className={styles.options} role="radiogroup" aria-label={t("agents.profile.title")}>
        {modes.map((item) => (
          <button
            key={item.mode}
            type="button"
            role="radio"
            aria-checked={value.mode === item.mode}
            disabled={disabled}
            className={`${styles.option} no-drag`}
            data-profile-mode={item.mode}
            onClick={() => selectMode(item.mode)}
          >
            <span className={styles.optionHead}>
              <span className={styles.optionTitle}>{item.title}</span>
              {item.recommended === true && (
                <span className={styles.badge}>{t("agents.profile.recommended")}</span>
              )}
            </span>
            <span className={styles.optionDesc}>{item.desc}</span>
          </button>
        ))}
      </div>

      {value.mode !== "default" && (
        <div className={styles.sub}>
          {value.mode === "custom" && (
            <label className={styles.pathField}>
              <span className={styles.shareTitle}>{t("agents.profile.customPath")}</span>
              <input
                className={styles.pathInput}
                value={value.path ?? ""}
                placeholder={customPlaceholder}
                spellCheck={false}
                disabled={disabled}
                aria-invalid={(showProblem && problem !== null) || undefined}
                onChange={(event) => onChange({ ...value, path: event.target.value })}
              />
              <span className={styles.shareHint}>{t("agents.profile.customPathHint")}</span>
              {showProblem && problem !== null && (
                <span className="form-error" role="alert">
                  {t(`agents.profile.error.${problem}`)}
                </span>
              )}
            </label>
          )}

          {isolation.canShareConfig && (
            <div className={styles.shareRow}>
              <span className={styles.shareText}>
                <span className={styles.shareTitle}>{t("agents.profile.shareConfig")}</span>
                <span className={styles.shareHint}>
                  {t("agents.profile.shareConfigHint", { dir: defaultDir || "~" })}
                </span>
              </span>
              <Switch
                size="sm"
                checked={value.shareConfig === true}
                disabled={disabled}
                aria-label={t("agents.profile.shareConfig")}
                onCheckedChange={(checked) =>
                  onChange({
                    ...value,
                    ...(checked ? { shareConfig: true } : { shareConfig: false }),
                  })
                }
              />
            </div>
          )}

          {resolvedPath !== undefined && (
            <div className={styles.resolved}>
              {envVar !== "" && <code className={styles.code}>{envVar}</code>}
              <code className={styles.code}>{resolvedPath}</code>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
