import { FALLBACK_LOCALE, SUPPORTED_LOCALES, type Locale } from "@zulv/shared/i18n";
import i18next from "i18next";
import { initReactI18next, useTranslation } from "react-i18next";
import { useSyncExternalStore } from "react";
import { createLocaleController, type LocaleEnv, type LocaleState } from "./controller.ts";
import { createDateTimeController, type DateTimePreferences } from "./dateTimeController.ts";
import { en } from "./locales/en.ts";
import { zhCN } from "./locales/zh-CN.ts";
import { zhTW } from "./locales/zh-TW.ts";

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "translation";
    resources: { translation: typeof zhCN };
  }
}

const RESOURCES: Record<Locale, { translation: typeof zhCN }> = {
  "zh-CN": { translation: zhCN },
  "zh-TW": { translation: zhTW },
  en: { translation: en },
};

export const i18n = i18next.createInstance();

// 三种语言全部静态打包(文案量很小),所以初始化是同步的,首次渲染前语言就位。
void i18n.use(initReactI18next).init({
  resources: RESOURCES,
  supportedLngs: [...SUPPORTED_LOCALES],
  lng: FALLBACK_LOCALE,
  fallbackLng: FALLBACK_LOCALE,
  initAsync: false,
  interpolation: { escapeValue: false },
});

// 没有 DOM 的环境(单元测试)里组件模块也会被 import:此时不读存储、不跟系统,固定用回退语言。
const env: LocaleEnv =
  typeof window === "undefined"
    ? {
        storage: { getItem: () => null, setItem: () => {} },
        document: { documentElement: { lang: "" } },
        languages: () => [],
        onLanguagesChange: () => {},
        i18n,
      }
    : {
        storage: localStorage,
        document,
        languages: () =>
          navigator.languages.length > 0 ? navigator.languages : [navigator.language],
        onLanguagesChange: (listener) => window.addEventListener("languagechange", listener),
        i18n,
      };

export const localeController = createLocaleController(env);

const subscribe = (listener: () => void) => localeController.store.subscribe(listener);
const getSnapshot = () => localeController.store.getState();

export function useLocale(): LocaleState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

// 时区和 12/24 小时制:同样没有 DOM 时不读存储。
export const dateTimeController = createDateTimeController(
  typeof window === "undefined" ? { getItem: () => null, setItem: () => {} } : localStorage,
);

const subscribeDateTime = (listener: () => void) => dateTimeController.store.subscribe(listener);
const getDateTimeSnapshot = () => dateTimeController.store.getState();

export function useDateTimePreferences(): DateTimePreferences {
  return useSyncExternalStore(subscribeDateTime, getDateTimeSnapshot, getDateTimeSnapshot);
}

export { useTranslation };
export const t = i18n.t.bind(i18n);
export type { LocalePreference, LocaleState } from "./controller.ts";
export type {
  DateStylePreference,
  DateTimePreferences,
  HourCyclePreference,
  TimeZonePreference,
} from "./dateTimeController.ts";
