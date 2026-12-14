import type { AgentInfo } from "@zulv/contracts";
import { Check, Pencil, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { ProviderIcon, selectableBrandKeys } from "../icons/ProviderIcon.tsx";
import { brandIconValue, parseAgentIcon } from "../icons/providerBrand.ts";
import { Button } from "../ui/Button.tsx";
import { Popover } from "../ui/Popover.tsx";
import { fileToIconPng, IconImageFailure } from "./iconImage.ts";
import styles from "./IconPicker.module.css";

interface IconPickerProps {
  readonly agent: Pick<AgentInfo, "id" | "name" | "command" | "icon">;
  /** `null` 清除、回到自动识别。 */
  readonly onChange: (icon: string | null) => void;
  readonly disabled?: boolean;
}

/**
 * 详情页头部那个大图标本身就是入口:点一下选内置品牌图标、上传图片(界面里压成小 PNG)或恢复自动识别。
 * 悬停和键盘聚焦时右下角出现一个铅笔角标,提示它能改。
 */
export function IconPicker({ agent, onChange, disabled = false }: IconPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const chosen = parseAgentIcon(agent.icon);

  const pick = (icon: string | null) => {
    setError(null);
    onChange(icon);
    setOpen(false);
  };
  const upload = async (file: File) => {
    setError(null);
    try {
      pick(await fileToIconPng(file));
    } catch (reason) {
      setError(
        t(`agents.icon.error.${reason instanceof IconImageFailure ? reason.code : "unreadable"}`),
      );
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="start"
      trigger={
        <button
          type="button"
          className={styles.trigger}
          disabled={disabled}
          aria-label={t("agents.icon.title")}
          title={t("agents.icon.title")}
          data-agent-icon-picker
        >
          <ProviderIcon agent={agent} size="xl" />
          <span className={styles.badge} aria-hidden>
            <Pencil size={10} strokeWidth={2} />
          </span>
        </button>
      }
    >
      <div className={styles.panel}>
        <div className={styles.grid} role="group" aria-label={t("agents.icon.title")}>
          {selectableBrandKeys().map((key) => {
            const active = chosen?.kind === "brand" && chosen.key === key;
            return (
              <button
                key={key}
                type="button"
                className={styles.cell}
                aria-label={key}
                title={key}
                aria-pressed={active}
                onClick={() => pick(brandIconValue(key))}
              >
                <ProviderIcon
                  agent={{ id: key, name: key, command: [], icon: brandIconValue(key) }}
                  size="lg"
                />
                {active && <Check size={10} strokeWidth={3} className={styles.check} aria-hidden />}
              </button>
            );
          })}
        </div>
        <div className={styles.footer}>
          <Button size="xs" variant="outline" onClick={() => fileInput.current?.click()}>
            <Upload size={12} strokeWidth={1.75} aria-hidden />
            {t("agents.icon.upload")}
          </Button>
          {chosen !== null && (
            <Button size="xs" variant="ghost" onClick={() => pick(null)}>
              {t("agents.icon.reset")}
            </Button>
          )}
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml,.svg"
            hidden
            data-agent-icon-file
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file !== undefined) void upload(file);
            }}
          />
        </div>
        {error !== null && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
      </div>
    </Popover>
  );
}
