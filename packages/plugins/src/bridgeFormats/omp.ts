import { isRecord } from "../spec.ts";
import { isHttpUrl, stringField, type ToolProfile } from "../toolHooks.ts";
import { extensionFormat, piProfile } from "./pi.ts";

// omp(oh-my-pi,pi 的分支):扩展 API 和 pi 一样,事件经同一个扩展交过来(研究记录 g2 §2C)。工具不同的地方:
// `read` 的 path 可以是网址(这时是 web.fetch);`web_search {query}`;`edit` 有三种参数形态,事件里由 omp 补上
// `path` / `paths`;MCP 工具名是 `mcp__<服务>_<工具>`(单下划线连接),拆不准服务名,不给画像。

export function ompProfile(toolName: string, input: unknown, cwd: string): ToolProfile | undefined {
  if (toolName.startsWith("mcp__")) return undefined;
  switch (toolName) {
    case "read": {
      const path = stringField(input, "path");
      if (isHttpUrl(path)) return { name: "web.fetch", input: { url: path } };
      return piProfile(toolName, input, cwd);
    }
    case "web_search": {
      const query = stringField(input, "query");
      return query === undefined || query === ""
        ? undefined
        : { name: "web.search", input: { queries: [query] } };
    }
    case "edit": {
      const paths =
        isRecord(input) && Array.isArray(input.paths)
          ? input.paths.filter((p): p is string => typeof p === "string")
          : [];
      if (paths.length > 0) {
        const profiles = paths.map((path) => piProfile("edit", { path }, cwd));
        if (profiles.some((profile) => profile === undefined)) return undefined;
        return {
          name: "file.modify",
          input: {
            operations: profiles.flatMap((profile) => profile!.input.operations as unknown[]),
          },
        };
      }
      return piProfile(toolName, input, cwd);
    }
    default:
      return piProfile(toolName, input, cwd);
  }
}

export const ompFormat = extensionFormat(ompProfile);
