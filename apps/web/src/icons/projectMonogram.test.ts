import { describe, expect, it } from "vite-plus/test";
import {
  MONOGRAM_TONES,
  projectMonogram,
  projectMonogramChar,
  projectToneIndex,
} from "./projectMonogram.ts";

describe("projectMonogramChar", () => {
  it("uppercases the first alphanumeric character and skips leading punctuation", () => {
    expect(projectMonogramChar("zulv")).toBe("Z");
    expect(projectMonogramChar("my-api")).toBe("M");
    expect(projectMonogramChar(".dotfiles")).toBe("D");
    expect(projectMonogramChar("_private")).toBe("P");
    expect(projectMonogramChar("  42-app  ")).toBe("4");
  });

  it("prefers the package segment for scoped names", () => {
    expect(projectMonogramChar("@zulv/server")).toBe("S");
    expect(projectMonogramChar("@org/")).toBe("O");
  });

  it("keeps CJK characters as-is and handles symbols or empty names", () => {
    expect(projectMonogramChar("旅途项目")).toBe("旅");
    expect(projectMonogramChar("プロジェクト")).toBe("プ");
    expect(projectMonogramChar("🚀")).toBe("🚀");
    expect(projectMonogramChar("---")).toBe("-");
    expect(projectMonogramChar("   ")).toBe("?");
  });
});

describe("projectMonogram", () => {
  it("maps seeds deterministically into the tone palette", () => {
    const a = projectToneIndex("/Users/me/repo-a");
    const b = projectToneIndex("/Users/me/repo-a");
    expect(a).toBe(b);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(MONOGRAM_TONES.length);
  });

  it("bases the tone on rootPath so the same directory keeps its color", () => {
    const first = projectMonogram({ id: "p1", name: "alpha", rootPath: "/work/demo" });
    const second = projectMonogram({ id: "p2", name: "beta", rootPath: "/work/demo" });
    expect(first.char).toBe("A");
    expect(second.char).toBe("B");
    expect(first.toneVar).toBe(second.toneVar);
  });
});
