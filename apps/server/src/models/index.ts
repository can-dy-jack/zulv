import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EMPTY_MODEL_DATA, defaultModelsPath, readModelData, type ModelData } from "@zulv/models";
import { createPricingResolver, priceTableOf, type ModelPricing } from "@zulv/usage";

/**
 * 模型库(`models.sqlite`):开发者维护、随客户端一起发、运行时只读。统计用它的价格,
 * 补全模型信息(上下文、模态、思考强度)用它的能力,别的地方不再联网查。
 * 数据怎么维护、表结构见 `packages/models`。
 */
export interface ModelBook {
  readonly data: ModelData;
  /** 按库里的价格查一个模型的价(没有就是 null,不猜)。 */
  readonly resolvePricing: (model: string) => ModelPricing | null;
  /** 读的哪个文件;没读到是 null。 */
  readonly path: string | null;
}

/** 没有模型库(文件缺了、读不了)时用的:没有价格也没有能力数据,别的功能照常。 */
export const emptyModelBook: ModelBook = {
  data: EMPTY_MODEL_DATA,
  resolvePricing: () => null,
  path: null,
};

export function createModelBook(data: ModelData, path: string | null = null): ModelBook {
  const priced = data.models.flatMap((row) =>
    row.price === undefined ? [] : [{ model: row.model, ...row.price }],
  );
  const byModel = new Map(priced.map((entry) => [entry.model, entry]));
  // 别名查价和主名字一样
  const aliased = data.aliases.flatMap(({ alias, model }) => {
    const entry = byModel.get(model);
    return entry === undefined ? [] : [{ ...entry, model: alias }];
  });
  return {
    data,
    resolvePricing: createPricingResolver(priceTableOf([...priced, ...aliased])),
    path,
  };
}

/**
 * 模型库文件在哪:`ZULV_MODELS_DB` > 和这个程序放在一起的 `models.sqlite`(打包后:和编出来的 server/bin.mjs 同目录,由桌面版的 package.mjs 拷进去)
 * > 源码里的 `packages/models/data/models.sqlite`(开发时)。都没有是 null。
 */
export function findModelsPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates = [
    env.ZULV_MODELS_DB,
    join(dirname(fileURLToPath(import.meta.url)), "models.sqlite"),
    defaultModelsPath(),
  ];
  return candidates.find((path) => path !== undefined && path !== "" && existsSync(path)) ?? null;
}

/** 读模型库;读不了只警告并退回空的(统计里的金额都会是"未定价")。 */
export function loadModelBook(path: string | null = findModelsPath()): ModelBook {
  if (path === null) {
    console.warn("models: model database not found, running without model prices and capabilities");
    return emptyModelBook;
  }
  try {
    return createModelBook(readModelData(path), path);
  } catch (error) {
    console.warn(
      `models: could not read the model database ${path}`,
      error instanceof Error ? error.message : error,
    );
    return emptyModelBook;
  }
}
