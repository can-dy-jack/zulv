import {
  createNotificationPreferences,
  type NotificationPreferences,
} from "@zulv/notifications/preferences";
import { useSyncExternalStore } from "react";

export const notificationPreferences = createNotificationPreferences({ storage: localStorage });

const subscribe = (listener: () => void) => notificationPreferences.store.subscribe(listener);
const getSnapshot = () => notificationPreferences.store.getState();

export function useNotificationPreferences(): NotificationPreferences {
  return useSyncExternalStore(subscribe, getSnapshot);
}
