import { DEFAULT_AUTO_SETTLE_DAYS, type ServerSettings } from "@zulv/contracts";
import type { Db } from "./db.ts";

const AUTO_SETTLE_KEY = "auto_settle_days";

export function getServerSettings(db: Db): ServerSettings {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(AUTO_SETTLE_KEY) as
    | { value: string }
    | undefined;
  const days = row === undefined ? Number.NaN : Number(row.value);
  return { autoSettleDays: Number.isInteger(days) && days >= 0 ? days : DEFAULT_AUTO_SETTLE_DAYS };
}

export function updateServerSettings(db: Db, input: Partial<ServerSettings>): ServerSettings {
  if (input.autoSettleDays !== undefined)
    db.prepare(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(AUTO_SETTLE_KEY, String(input.autoSettleDays));
  return getServerSettings(db);
}
