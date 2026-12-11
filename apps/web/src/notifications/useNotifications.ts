import type { NotificationEvent } from "@zulv/notifications/detector";
import { browserNotificationEnv } from "@zulv/notifications/permission";
import { startNotifications } from "@zulv/notifications/service";
import { useEffect, useRef } from "react";
import { useTranslation } from "../i18n/index.ts";
import { projectLabel } from "../sidebar/sidebarThreads.ts";
import { shell } from "../state/runtime.ts";
import { notificationPreferences } from "./preferences.ts";

const MAX_REASON_CHARS = 120;

/**
 * 回复完成、运行失败、需要审批时弹系统通知(规则、偏好见 `@zulv/notifications`)。在 App 里挂一次;
 * 订阅只建一次,界面语言和路由的变化靠 ref 读到最新的。
 */
export function useNotifications(options: {
  /** 正在看的对话(没有就是 null)。 */
  readonly viewingThreadId: string | null;
  readonly openThread: (threadId: string) => void;
}) {
  const { t } = useTranslation();
  const latest = useRef({ t, ...options });
  latest.current = { t, ...options };

  useEffect(
    () =>
      startNotifications({
        env: browserNotificationEnv(),
        shell,
        preferences: notificationPreferences.store,
        getContext: () => ({
          focused: document.visibilityState === "visible" && document.hasFocus(),
          viewingThreadId: latest.current.viewingThreadId,
        }),
        open: (threadId) => latest.current.openThread(threadId),
        describe: (event: NotificationEvent) => {
          const { t } = latest.current;
          const { projects, threads } = shell.store.getState().shell;
          const thread = threads.find((entry) => entry.thread.id === event.threadId)?.thread;
          const project = projects.find((entry) => entry.id === thread?.projectId);
          const message =
            event.kind === "completed"
              ? t("notifications.message.completed")
              : event.kind === "approval"
                ? t("notifications.message.approval")
                : event.error === undefined
                  ? t("notifications.message.failed")
                  : t("notifications.message.failedWithReason", {
                      reason: event.error.slice(0, MAX_REASON_CHARS),
                    });
          const projectName =
            project === undefined ? "" : projectLabel(project, t("sidebar.noProject"));
          return {
            title: thread?.title ?? "zulv",
            body:
              projectName === ""
                ? message
                : t("notifications.message.withProject", { message, project: projectName }),
          };
        },
      }),
    [],
  );
}
