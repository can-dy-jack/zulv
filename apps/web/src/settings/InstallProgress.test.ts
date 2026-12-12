import { describe, expect, it } from "vite-plus/test";
import { formatBytes, progressFraction } from "./InstallProgress.tsx";

describe("install progress", () => {
  it("writes sizes the way people read them", () => {
    expect(formatBytes(0)).toBe("0 KB");
    expect(formatBytes(512 * 1024)).toBe("512 KB");
    expect(formatBytes(1.5 * 1024 * 1024)).toBe("1.5 MB");
    expect(formatBytes(250 * 1024 * 1024)).toBe("250 MB");
  });

  it("only has a fraction when the total is known", () => {
    expect(progressFraction({ phase: "downloading", received: 25, total: 100 })).toBe(0.25);
    expect(progressFraction({ phase: "downloading", received: 500, total: 100 })).toBe(1);
    expect(progressFraction({ phase: "downloading", received: 25 })).toBeNull();
    expect(progressFraction({ phase: "downloading", received: 0, total: 0 })).toBeNull();
    expect(progressFraction({ phase: "extracting", received: 0 })).toBe(1);
    expect(progressFraction({ phase: "installing", received: 0 })).toBeNull();
    expect(progressFraction({ phase: "verifying", received: 0 })).toBeNull();
  });
});
