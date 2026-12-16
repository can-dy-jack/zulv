import type { ThreadPort } from "@zulv/contracts";
import { Globe, X } from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { portLabel } from "./threadPorts.ts";
import styles from "./PortNotice.module.css";

/** 提示自己消失的时间。 */
const DISMISS_AFTER_MS = 12_000;

/** 线程里检测到新的本机服务时浮在右上角的小提示:"localhost:5173 已就绪 · 打开"。 */
export function PortNotice({
  port,
  onOpen,
  onDismiss,
}: {
  readonly port: ThreadPort;
  readonly onOpen: () => void;
  readonly onDismiss: () => void;
}) {
  const { t } = useTranslation();
  useEffect(() => {
    const timer = setTimeout(onDismiss, DISMISS_AFTER_MS);
    return () => clearTimeout(timer);
  }, [port, onDismiss]);
  return (
    <div className={`${styles.root} no-drag`} role="status" data-port-notice={port.port}>
      <Globe className={styles.icon} size={14} strokeWidth={1.75} aria-hidden />
      <span className={styles.text}>
        {t("browser.portReady", { address: portLabel(port) })}
        {port.process !== null && <span className={styles.process}>{port.process}</span>}
      </span>
      <Button size="xs" variant="primary" onClick={onOpen}>
        {t("browser.open")}
      </Button>
      <Button
        size="xs"
        variant="ghost"
        icon
        aria-label={t("browser.dismiss")}
        title={t("browser.dismiss")}
        onClick={onDismiss}
      >
        <X size={12} strokeWidth={2} aria-hidden />
      </Button>
    </div>
  );
}
