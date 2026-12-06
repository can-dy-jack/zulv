import {
  DEFAULT_AUTO_SETTLE_DAYS,
  DEFAULT_RESPONSE_STREAMING,
  type ResponseStreaming,
  type ServerSettings,
} from "@zulv/contracts";
import type { Db } from "./db.ts";

const AUTO_SETTLE_KEY = "auto_settle_days";
const RESPONSE_STREAMING_KEY = "response_streaming";

const readMeta = (db: Db, key: string): string | undefined =>
  (db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)
    ?.value;

const writeMeta = (db: Db, key: string, value: string): void => {
  db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, value);
};

export function getResponseStreaming(db: Db): ResponseStreaming {
  const value = readMeta(db, RESPONSE_STREAMING_KEY);
  return value === "realtime" || value === "paragraph" ? value : DEFAULT_RESPONSE_STREAMING;
}

export function getServerSettings(db: Db): ServerSettings {
  const days = Number(readMeta(db, AUTO_SETTLE_KEY) ?? Number.NaN);
  return {
    autoSettleDays: Number.isInteger(days) && days >= 0 ? days : DEFAULT_AUTO_SETTLE_DAYS,
    responseStreaming: getResponseStreaming(db),
  };
}

export function updateServerSettings(db: Db, input: Partial<ServerSettings>): ServerSettings {
  if (input.autoSettleDays !== undefined)
    writeMeta(db, AUTO_SETTLE_KEY, String(input.autoSettleDays));
  if (input.responseStreaming !== undefined)
    writeMeta(db, RESPONSE_STREAMING_KEY, input.responseStreaming);
  return getServerSettings(db);
}
