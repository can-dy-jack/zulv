import { i18n } from "./index.ts";

type DateInput = string | number | Date;

/** 日期时间统一走这里,按当前界面语言格式化。 */
export const formatDateTime = (value: DateInput): string =>
  new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(value),
  );

export const formatTime = (value: DateInput): string =>
  new Intl.DateTimeFormat(i18n.language, { timeStyle: "short" }).format(new Date(value));
