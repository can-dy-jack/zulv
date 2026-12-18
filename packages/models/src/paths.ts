import { fileURLToPath } from "node:url";

/** 随源码带的快照(开发时从源码跑用它);打包后的位置由服务端的入口决定(见 `apps/server/src/main.ts`)。 */
export const defaultSnapshotPath = (): string =>
  fileURLToPath(new URL("../data/snapshot.json.gz", import.meta.url));
