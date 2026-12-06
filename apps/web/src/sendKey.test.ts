import { describe, expect, it } from "vite-plus/test";
import { isSendKeyEvent } from "./sendKey.ts";

const key = (init: Partial<Parameters<typeof isSendKeyEvent>[0]> = {}) => ({
  key: "Enter",
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  isComposing: false,
  ...init,
});

describe("isSendKeyEvent", () => {
  it("enter:Enter 发送,Shift+Enter 换行", () => {
    expect(isSendKeyEvent(key(), "enter", true, "a\nb")).toBe(true);
    expect(isSendKeyEvent(key({ shiftKey: true }), "enter", true, "a")).toBe(false);
  });

  it("mod-enter-multiline:单行 Enter 发送,多行要 ⌘/Ctrl", () => {
    expect(isSendKeyEvent(key(), "mod-enter-multiline", true, "one line")).toBe(true);
    expect(isSendKeyEvent(key(), "mod-enter-multiline", true, "a\nb")).toBe(false);
    expect(isSendKeyEvent(key({ metaKey: true }), "mod-enter-multiline", true, "a\nb")).toBe(true);
  });

  it("mod-enter:只有 ⌘/Ctrl+Enter 发送,且只认本平台的修饰键", () => {
    expect(isSendKeyEvent(key(), "mod-enter", true, "a")).toBe(false);
    expect(isSendKeyEvent(key({ metaKey: true }), "mod-enter", true, "a")).toBe(true);
    expect(isSendKeyEvent(key({ ctrlKey: true }), "mod-enter", true, "a")).toBe(false);
    expect(isSendKeyEvent(key({ ctrlKey: true }), "mod-enter", false, "a")).toBe(true);
    expect(isSendKeyEvent(key({ metaKey: true, shiftKey: true }), "mod-enter", true, "a")).toBe(
      false,
    );
  });

  it("输入法组字中和其他按键不发送", () => {
    expect(isSendKeyEvent(key({ isComposing: true }), "enter", true, "a")).toBe(false);
    expect(isSendKeyEvent(key({ key: "a" }), "enter", true, "a")).toBe(false);
  });
});
