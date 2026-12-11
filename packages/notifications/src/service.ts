import type { ShellStore } from "@zulv/client-runtime/shellStore";
import type { Store } from "@zulv/client-runtime/store";
import { createNotificationDetector } from "./detector.ts";
import { createNotifier, type NotifierOptions } from "./notifier.ts";
import type { NotificationPreferences } from "./preferences.ts";

export interface NotificationServiceOptions extends Omit<NotifierOptions, "getPreferences"> {
  readonly shell: Pick<ShellStore, "subscribeItems">;
  readonly preferences: Store<NotificationPreferences>;
}

/** 订阅壳流,把该通知的时刻交给 notifier;返回停止函数。 */
export function startNotifications(options: NotificationServiceOptions): () => void {
  const detector = createNotificationDetector();
  const notifier = createNotifier({
    env: options.env,
    getPreferences: () => options.preferences.getState(),
    getContext: options.getContext,
    describe: options.describe,
    open: options.open,
  });
  return options.shell.subscribeItems((item) => {
    for (const event of detector.observe(item)) notifier.notify(event);
  });
}
