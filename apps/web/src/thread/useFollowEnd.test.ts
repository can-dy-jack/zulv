import { describe, expect, it } from "vite-plus/test";
import { releasesFollow } from "./useFollowEnd.ts";

const atEnd = { overflows: true, atEnd: true };
const away = { overflows: true, atEnd: false };

describe("releasesFollow", () => {
  it("向上的滚轮/按键放开跟随,但内容没溢出时不算", () => {
    expect(releasesFollow({ source: "wheel", direction: "up" }, atEnd)).toBe(true);
    expect(releasesFollow({ source: "key", direction: "up" }, atEnd)).toBe(true);
    expect(
      releasesFollow({ source: "wheel", direction: "up" }, { overflows: false, atEnd: true }),
    ).toBe(false);
  });

  it("向下的输入只在离开底部时放开(流式变高的那一帧不能误放开)", () => {
    expect(releasesFollow({ source: "wheel", direction: "down" }, atEnd)).toBe(false);
    expect(releasesFollow({ source: "key", direction: "down" }, away)).toBe(true);
  });

  it("触摸只在离开底部后放开,滚动条按下只看是否溢出", () => {
    expect(releasesFollow({ source: "touch" }, atEnd)).toBe(false);
    expect(releasesFollow({ source: "touch" }, away)).toBe(true);
    expect(releasesFollow({ source: "scrollbar" }, atEnd)).toBe(true);
    expect(releasesFollow({ source: "scrollbar" }, { overflows: false, atEnd: true })).toBe(false);
  });
});
