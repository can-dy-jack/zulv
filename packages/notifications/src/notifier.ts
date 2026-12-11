import type { NotificationEvent } from "./detector.ts";
import { notificationSupport, type NotificationEnv } from "./permission.ts";
import { shouldNotify, type NotificationContext } from "./policy.ts";
import type { NotificationPreferences } from "./preferences.ts";

export interface NotificationContent {
  readonly title: string;
  readonly body: string;
}

export interface NotifierOptions {
  readonly env: NotificationEnv;
  readonly getPreferences: () => NotificationPreferences;
  readonly getContext: () => NotificationContext;
  /** 事件 → 通知的标题和正文(展示文案由调用方按界面语言生成)。 */
  readonly describe: (event: NotificationEvent) => NotificationContent;
  /** 点通知:打开这个对话。 */
  readonly open: (threadId: string) => void;
}

function show(
  env: NotificationEnv,
  content: NotificationContent,
  options: { readonly tag: string; readonly sound: boolean; readonly onClick: () => void },
): boolean {
  if (notificationSupport(env) !== "granted" || env.Notification === undefined) return false;
  try {
    const notification = new env.Notification(content.title, {
      body: content.body,
      // 同一个 run 的同一种通知,浏览器只留一条(多个标签页也只弹一次)
      tag: options.tag,
      // 不静音就由系统播放默认提示音
      silent: !options.sound,
    });
    notification.onclick = () => {
      env.focusWindow?.();
      options.onClick();
      notification.close();
    };
    return true;
  } catch {
    return false;
  }
}

export interface Notifier {
  /** 按偏好和当前上下文决定要不要弹;弹了返回 true。 */
  notify(event: NotificationEvent): boolean;
}

export function createNotifier(options: NotifierOptions): Notifier {
  return {
    notify(event) {
      const preferences = options.getPreferences();
      if (!shouldNotify(preferences, event, options.getContext())) return false;
      return show(options.env, options.describe(event), {
        tag: `zulv:${event.kind}:${event.runId}`,
        sound: preferences.sound,
        onClick: () => options.open(event.threadId),
      });
    },
  };
}

/** 设置页的"发送测试通知":不看总开关和前台规则,只看系统权限,声音按偏好。 */
export function sendTestNotification(
  env: NotificationEnv,
  preferences: NotificationPreferences,
  content: NotificationContent,
): boolean {
  return show(env, content, {
    tag: "zulv:test",
    sound: preferences.sound,
    onClick: () => {},
  });
}
