import type { CreditRate, CreditRateList } from "@zulv/contracts";
import type { ModelPricing } from "@zulv/usage";
import type { Db } from "../persistence/db.ts";

/**
 * 按点数计费的 Provider 每点折多少美元的官方价(用户可以改,见 `setCreditRate`)。
 * Kiro:付费套餐都是每月固定点数,Pro $20 / 1,000、Pro+ $40 / 2,000、Pro Max $100 / 5,000、Power $200 / 10,000,
 * 折下来都是每点 $0.02;超出套餐的按 $0.04 另算(kiro.dev/pricing,2026-12 核对)。默认取套餐内的 $0.02。
 */
export const DEFAULT_CREDIT_PRICES: Readonly<Record<string, number>> = { kiro: 0.02 };

const KEY = "credit_rates";
/** 一点最多折多少美元(防止填错一个数量级把统计弄得没法看)。 */
export const MAX_CREDIT_PRICE = 100;

function readCustom(db: Db): Record<string, number> {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(KEY) as
    | { value: string }
    | undefined;
  if (row === undefined) return {};
  try {
    const parsed: unknown = JSON.parse(row.value);
    if (typeof parsed !== "object" || parsed === null) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, number] =>
          typeof entry[1] === "number" &&
          Number.isFinite(entry[1]) &&
          entry[1] >= 0 &&
          entry[1] <= MAX_CREDIT_PRICE,
      ),
    );
  } catch {
    return {};
  }
}

/** 现在用的每点价格:用户改过的优先,其次官方价;都没有是 null(那部分算"未定价")。 */
export function creditPrice(db: Db, provider: string): number | null {
  return readCustom(db)[provider] ?? DEFAULT_CREDIT_PRICES[provider] ?? null;
}

/** 每点价格换成"每百万 token"的价目,好交给 `summarizeUsage`(点数放在 `input` 里)。 */
export function creditPricing(usdPerCredit: number): ModelPricing {
  const perMillion = usdPerCredit * 1_000_000;
  return { inputPerMillionUsd: perMillion, outputPerMillionUsd: perMillion };
}

/** 列表:有官方价的,加上库里出现过的。 */
export function listCreditRates(db: Db): CreditRateList {
  const custom = readCustom(db);
  const seen = (
    db.prepare("SELECT DISTINCT provider FROM run_credits").all() as unknown as Array<{
      provider: string;
    }>
  ).map((row) => row.provider);
  const providers = [...new Set([...Object.keys(DEFAULT_CREDIT_PRICES), ...seen])]
    .filter((provider) => provider !== "")
    .sort();
  return {
    rates: providers.map((provider): CreditRate => ({
      provider,
      usd: custom[provider] ?? DEFAULT_CREDIT_PRICES[provider] ?? null,
      defaultUsd: DEFAULT_CREDIT_PRICES[provider] ?? null,
      custom: provider in custom,
    })),
  };
}

/** 改一个 Provider 的每点价格;`usd` 为 null 恢复官方价。非法值抛错。 */
export function setCreditRate(db: Db, provider: string, usd: number | null): CreditRateList {
  if (provider.trim() === "") throw new Error("Unknown provider.");
  if (usd !== null && (!Number.isFinite(usd) || usd < 0 || usd > MAX_CREDIT_PRICE))
    throw new Error(`The price per credit must be between 0 and ${MAX_CREDIT_PRICE} USD.`);
  const custom = readCustom(db);
  if (usd === null) delete custom[provider];
  else custom[provider] = usd;
  db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(KEY, JSON.stringify(custom));
  return listCreditRates(db);
}
