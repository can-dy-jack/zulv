import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import { OPEN_SOURCE_DEPENDENCIES, REFERENCED_PROJECTS } from "./openSource.ts";

const ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

function collectWorkspaceRuntimeDependencies(): string[] {
  const names = new Set<string>();
  for (const group of ["apps", "packages"] as const) {
    const dir = join(ROOT, group);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkg = JSON.parse(readFileSync(join(dir, entry.name, "package.json"), "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      for (const dep of Object.keys(pkg.dependencies ?? {})) {
        if (!dep.startsWith("@zulv/")) names.add(dep);
      }
      // 桌面壳把 electron 放在 devDependencies 里,打包时随应用发布
      if (group === "apps" && entry.name === "desktop" && pkg.devDependencies?.electron) {
        names.add("electron");
      }
    }
  }
  return [...names].sort();
}

describe("openSource registry", () => {
  it("lists every direct third-party runtime dependency across workspace manifests", () => {
    const expected = collectWorkspaceRuntimeDependencies();
    const actual = OPEN_SOURCE_DEPENDENCIES.flatMap((item) => item.packages).sort();
    expect(actual).toEqual(expected);
  });

  it("uses unique identifiers and valid https URLs and licenses", () => {
    expect(new Set(REFERENCED_PROJECTS.map((item) => item.id)).size).toBe(
      REFERENCED_PROJECTS.length,
    );
    expect(new Set(OPEN_SOURCE_DEPENDENCIES.map((item) => item.name)).size).toBe(
      OPEN_SOURCE_DEPENDENCIES.length,
    );
    for (const item of [...REFERENCED_PROJECTS, ...OPEN_SOURCE_DEPENDENCIES]) {
      expect(item.url.startsWith("https://"), item.url).toBe(true);
      expect(item.license.trim().length, item.url).toBeGreaterThan(0);
    }
  });
});
