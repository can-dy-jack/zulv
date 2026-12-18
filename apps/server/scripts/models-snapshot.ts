import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  LITELLM_URL,
  MODELS_DEV_URL,
  buildSnapshot,
  defaultSnapshotPath,
  keepRetired,
} from "@zulv/models";
import { readSnapshotFile, writeSnapshotFile } from "../src/models/index.ts";

// 开发者工具:刷新随客户端带的模型库快照(packages/models/data/snapshot.json.gz)。
// 从 models.dev(能力和第一方价格)和 LiteLLM(兜底价格)拉最新数据整理成快照;
// 上游删掉的老模型(有价格的)从上一份快照里带过来、标成已下线,历史用量还能算金额。
//
// 用法(在仓库根目录):
//   vp run --filter @zulv/server models:snapshot [-- --models-dev api.json --litellm prices.json --previous old.json.gz --out new.json.gz]
//
//   --models-dev / --litellm  用本地下载好的文件,不联网
//   --previous                上一份快照,默认是现在随客户端带的那份
//   --out                     写到哪,默认覆盖随客户端带的那份

const args = process.argv.slice(2);
const value = (name: string): string | undefined => {
  const at = args.indexOf(name);
  const next = at === -1 ? undefined : args[at + 1];
  return next === undefined || next.startsWith("--") ? undefined : next;
};

async function load(file: string | undefined, url: string): Promise<unknown> {
  if (file !== undefined) return JSON.parse(readFileSync(resolve(file), "utf8")) as unknown;
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return (await response.json()) as unknown;
}

const out = resolve(value("--out") ?? defaultSnapshotPath());
const previous = readSnapshotFile(resolve(value("--previous") ?? defaultSnapshotPath()));
const snapshot = keepRetired(
  previous,
  buildSnapshot(
    await load(value("--models-dev"), MODELS_DEV_URL),
    await load(value("--litellm"), LITELLM_URL),
  ),
);
writeSnapshotFile(out, snapshot);
const { models } = snapshot.data;
console.log(
  `${out}: ${models.length} models (${models.filter((row) => row.price !== undefined).length} priced, ${models.filter((row) => row.status === "retired").length} retired), ${snapshot.fallbackPrices.length} fallback prices`,
);
