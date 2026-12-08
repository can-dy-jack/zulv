import { MessageSquare } from "lucide-react";
import { listCommands } from "../commands/registry.ts";
import { formatShortcut, isMacPlatform, SHORTCUTS } from "../commands/shortcuts.ts";
import styles from "./EmptyState.module.css";
import { useScopes } from "../state/hooks.ts";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";

/** 没有选中任何线程时的首页。 */
export function HomeEmpty() {
  const { t } = useTranslation();
  const canWrite = useScopes().has("write");
  const newThread = () =>
    listCommands()
      .find((command) => command.id === "new-thread")
      ?.run();
  return (
    <main className="thread">
      <div className="toolbar-spacer" />
      <div className={`${styles.root} ${styles.home}`}>
        <span className={styles.iconBadge} aria-hidden>
          <MessageSquare className={styles.icon} size={20} strokeWidth={1.6} aria-hidden />
        </span>
        <h1 className={styles.title}>{t("thread.empty")}</h1>
        <p className={styles.hint}>{t("thread.emptyHint")}</p>
        {canWrite && (
          <Button variant="primary" onClick={newThread}>
            {t("sidebar.newThread")}
            <kbd className={styles.kbd}>
              {formatShortcut(SHORTCUTS["new-thread"].keys, isMacPlatform())}
            </kbd>
          </Button>
        )}
      </div>
    </main>
  );
}
