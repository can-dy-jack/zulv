import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { defaultModelsPath, readModelData } from "@zulv/models";
import { planImport, writeDrafts, type GapQuery } from "./modelsDev.ts";

// 开发者工具:把 models.dev 的数据导成模型库(packages/models/data/models.sqlite)里的草稿行,再人工核对。
// 不随客户端发,运行时也不联网;只加不改:库里已有的模型不动。默认只打印计划,加 --write 才写库。
//
// 用法(在仓库根目录):
//   vp run --filter @zulv/server models:import -- --from-agents [--write]
//   vp run --filter @zulv/server models:import -- --vendors deepseek,moonshotai,zhipuai [--write]
//
//   --from-agents [zulv.sqlite]  取本机各 agent 报过的模型(默认 ~/.zulv/zulv.sqlite),库里查不到的才去 models.dev 找
//   --vendors a,b                整家厂商导入(models.dev 的 canonical 前缀,如 deepseek、moonshotai、zhipuai、xai)
//   --file models.dev.json       用本地下载好的 api.json,不联网
//   --db path                    要改的库,默认是 packages/models/data/models.sqlite
//   --reseller-prices            没有第一方价格时,取转售平台价格的中位数(默认不录价格:转售价各家不一样,会误导)
//   --write                      真的写库(没有这个参数只是预览)
// 导入的行 verified_at 是空的、note 以"草稿"开头:`SELECT model FROM models WHERE verified_at IS NULL`
// 就是还没核对的清单;核对完把价格、能力改对,填上 verified_at 并改掉 note。

const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(name);
const value = (name: string): string | undefined => {
  const at = args.indexOf(name);
  const next = at === -1 ? undefined : args[at + 1];
  return next === undefined || next.startsWith("--") ? undefined : next;
};

const vendors = (value("--vendors") ?? "")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);
const fromAgents = flag("--from-agents");
if (vendors.length === 0 && !fromAgents) {
  console.error(
    "Nothing to import: pass --from-agents and/or --vendors a,b (see the header of this file).",
  );
  process.exit(2);
}

const dbPath = resolve(value("--db") ?? defaultModelsPath());
const today = new Date().toISOString().slice(0, 10);

async function loadRaw(): Promise<unknown> {
  const file = value("--file");
  if (file !== undefined) return JSON.parse(readFileSync(file, "utf8")) as unknown;
  const response = await fetch("https://models.dev/api.json", {
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) throw new Error(`models.dev answered ${response.status}`);
  return (await response.json()) as unknown;
}

function agentQueries(): GapQuery[] {
  const path = resolve(value("--from-agents") ?? join(homedir(), ".zulv", "zulv.sqlite"));
  // immutable:不碰正在运行的服务端的库(不建 -wal / -shm,不加锁)
  const db = new DatabaseSync(`file:${path}?mode=ro&immutable=1`, { readOnly: true });
  const seen = new Map<string, GapQuery>();
  for (const row of db.prepare("SELECT fetched_json FROM agent_models").all() as Array<{
    fetched_json: string | null;
  }>) {
    try {
      const models = (JSON.parse(row.fetched_json ?? "{}") as { models?: unknown }).models;
      if (!Array.isArray(models)) continue;
      for (const model of models as Array<Record<string, unknown>>)
        if (typeof model["id"] === "string" && !seen.has(model["id"]))
          seen.set(model["id"], {
            id: model["id"],
            name: typeof model["name"] === "string" ? model["name"] : undefined,
            description:
              typeof model["description"] === "string" ? model["description"] : undefined,
          });
    } catch {
      // 坏的清单跳过
    }
  }
  db.close();
  return [...seen.values()];
}

const queries = fromAgents ? agentQueries() : [];
const current = readModelData(dbPath);
const plan = planImport(await loadRaw(), current, {
  vendors,
  queries,
  importedOn: today,
  resellerPrices: flag("--reseller-prices"),
});

const price = (row: (typeof plan.rows)[number]): string =>
  row.price === undefined ? "-" : `${row.price.input}/${row.price.output}`;
console.log(
  `database: ${dbPath} (${current.models.length} models, ${current.aliases.length} aliases)`,
);
if (fromAgents) console.log(`agent models looked at: ${queries.length}`);
console.log(`\nnew draft rows: ${plan.rows.length}`);
for (const row of plan.rows)
  console.log(
    `  ${row.vendor.padEnd(14)} ${row.model.padEnd(40)} ${String(row.contextWindow ?? "-").padStart(8)} ctx  $${price(row).padEnd(12)} ${row.kind}${row.price !== undefined && row.note?.includes("居中") ? "  [price is a reseller median]" : ""}`,
  );
console.log(`\nnew aliases: ${plan.aliases.length}`);
for (const entry of plan.aliases) console.log(`  ${entry.alias}  ->  ${entry.model}`);
if (plan.existing.length > 0)
  console.log(`\nalready in the database (left alone): ${plan.existing.length}`);
if (plan.conflicts.length > 0)
  console.log(
    `\nkey conflicts (kept the one on more platforms):\n  ${plan.conflicts.join("\n  ")}`,
  );
if (plan.unmatched.length > 0)
  console.log(
    `\nnot in models.dev either, fill these by hand: ${plan.unmatched.length}\n  ${plan.unmatched.join("\n  ")}`,
  );

if (!flag("--write")) {
  console.log("\nDry run. Add --write to put the rows above into the database.");
} else {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON");
  try {
    writeDrafts(db, plan);
    // 库要保持传统日志模式(运行时只读打开,WAL 会出问题)
    db.exec("PRAGMA journal_mode = DELETE");
  } finally {
    db.close();
  }
  console.log(
    `\nWrote ${plan.rows.length} rows and ${plan.aliases.length} aliases. Review them: SELECT * FROM models WHERE verified_at IS NULL;`,
  );
}
