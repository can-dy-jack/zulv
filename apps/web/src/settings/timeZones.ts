export interface TimeZoneOption {
  /** IANA 时区名,如 `Asia/Shanghai`。 */
  readonly value: string;
  /** 时区名加此刻的 UTC 偏移,如 `Asia/Shanghai (GMT+8)`。 */
  readonly label: string;
}

/** 浏览器当前的本地时区(`system` 实际指向的那个)。 */
export function systemTimeZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** 此刻该时区的偏移,如 `GMT+8`、`GMT-3:30`;读不出来返回空串。 */
export function timeZoneOffset(timeZone: string, at: Date): string {
  try {
    const parts = new Intl.DateTimeFormat("en", { timeZone, timeZoneName: "shortOffset" })
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName");
    return parts?.value ?? "";
  } catch {
    return "";
  }
}

/**
 * 可选的时区:浏览器支持的全部 IANA 时区加 UTC;`extra` 里不在其中的(比如存下的别名)也补上,
 * 免得当前值在下拉里找不到。
 */
export function listTimeZones(at: Date, extra: readonly string[] = []): TimeZoneOption[] {
  const names = new Set<string>(Intl.supportedValuesOf("timeZone"));
  names.add("UTC");
  for (const name of extra) if (name !== "system") names.add(name);
  return [...names]
    .sort((a, b) => (a === "UTC" ? -1 : b === "UTC" ? 1 : a.localeCompare(b)))
    .map((value) => {
      const offset = timeZoneOffset(value, at);
      return { value, label: offset === "" ? value : `${value} (${offset})` };
    });
}
