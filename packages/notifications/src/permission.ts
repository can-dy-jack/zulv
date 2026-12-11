/** `Notification` 构造函数里这个包用到的那部分,方便测试时换成假的。 */
export interface NotificationLike {
  onclick: (() => void) | null;
  close(): void;
}
export interface NotificationCtor {
  new (title: string, options?: NotificationOptions): NotificationLike;
  readonly permission: NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
}

export interface NotificationEnv {
  readonly Notification: NotificationCtor | undefined;
  readonly isSecureContext: boolean;
  /** 点通知时把窗口带到前台。 */
  readonly focusWindow?: () => void;
}

export type NotificationSupport = "unsupported" | "insecure" | "default" | "granted" | "denied";

/** 浏览器(含桌面版)里的环境;没有 `window` 时(测试、SSR)是"不支持"。 */
export function browserNotificationEnv(): NotificationEnv {
  if (typeof window === "undefined") return { Notification: undefined, isSecureContext: false };
  return {
    Notification: window.Notification as unknown as NotificationCtor | undefined,
    isSecureContext: window.isSecureContext,
    focusWindow: () => window.focus(),
  };
}

/** 能不能弹系统通知:不支持、不是安全上下文(http 局域网地址)、或系统权限的状态。 */
export function notificationSupport(env: NotificationEnv): NotificationSupport {
  if (env.Notification === undefined) return "unsupported";
  if (!env.isSecureContext) return "insecure";
  return env.Notification.permission;
}

/** 申请系统权限;必须在用户点击等手势里调用。返回申请后的状态。 */
export async function requestNotificationPermission(
  env: NotificationEnv,
): Promise<NotificationSupport> {
  if (env.Notification === undefined || !env.isSecureContext) return notificationSupport(env);
  try {
    await env.Notification.requestPermission();
  } catch {
    // 个别浏览器会拒绝在非手势里申请:状态保持不变
  }
  return notificationSupport(env);
}
