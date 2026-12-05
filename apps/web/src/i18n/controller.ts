import { createStore, type Store } from "@zulv/client-runtime/store";
import { isLocale, resolveLocale, type Locale } from "@zulv/shared/i18n";

export type LocalePreference = "system" | Locale;

export interface LocaleState {
  readonly preference: LocalePreference;
  /** 实际在用的语言:preference 为 system 时由系统语言解析得出。 */
  readonly locale: Locale;
}

export interface LocaleEnv {
  readonly storage: Pick<Storage, "getItem" | "setItem">;
  readonly document: { readonly documentElement: { lang: string } };
  /** `navigator.languages`,按用户偏好排序。 */
  readonly languages: () => readonly string[];
  /** 系统语言变化(`languagechange`)时调用 listener。 */
  readonly onLanguagesChange: (listener: () => void) => void;
  readonly i18n: { changeLanguage(locale: string): unknown };
}

export const LOCALE_KEY = "zulv.locale";
/** 首帧防闪烁:public/theme-boot.js 在样式加载前读它,先把 `<html lang>` 定下来。 */
export const LOCALE_BOOT_KEY = "zulv.locale.boot";

export interface LocaleController {
  readonly store: Store<LocaleState>;
  /** `"system"` 或某个受支持的语言;其他值忽略(来自 UI 的 Select 是 string)。 */
  setPreference(preference: string): void;
}

function readPreference(storage: LocaleEnv["storage"]): LocalePreference {
  try {
    const raw = storage.getItem(LOCALE_KEY);
    const value: unknown = raw === null ? null : JSON.parse(raw);
    return isLocale(value) ? value : "system";
  } catch {
    return "system";
  }
}

function write(storage: LocaleEnv["storage"], key: string, value: unknown): void {
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // 存储不可用时只是不记住选择,不影响使用
  }
}

export function createLocaleController(env: LocaleEnv): LocaleController {
  const compute = (preference: LocalePreference): LocaleState => ({
    preference,
    locale: preference === "system" ? resolveLocale(env.languages()) : preference,
  });

  const store = createStore<LocaleState>(compute(readPreference(env.storage)));

  function apply({ locale }: LocaleState): void {
    void env.i18n.changeLanguage(locale);
    env.document.documentElement.lang = locale;
    write(env.storage, LOCALE_BOOT_KEY, locale);
  }

  store.subscribe(() => apply(store.getState()));
  apply(store.getState());

  env.onLanguagesChange(() => {
    const { preference } = store.getState();
    if (preference === "system") store.setState(compute(preference));
  });

  return {
    store,
    setPreference(value) {
      const preference: LocalePreference | null =
        value === "system" ? "system" : isLocale(value) ? value : null;
      if (preference === null) return;
      // system 以 "system" 存,而不是存当时解析出的语言,这样之后系统语言变了还能跟着走
      write(env.storage, LOCALE_KEY, preference);
      store.setState(compute(preference));
    },
  };
}
