import { describe, expect, it } from "vite-plus/test";
import { layoutStack, STACK } from "./toastStack.ts";

const entries = (...ids: string[]) =>
  ids.map((id) => ({ id: id.replace("!", ""), open: !id.startsWith("!") }));
// 最新的在最后:d 排最前
const heights = { a: 40, b: 50, c: 60, d: 70 };

describe("toast stack layout", () => {
  it("collapses older toasts behind the newest one", () => {
    const slots = layoutStack(entries("a", "b", "c", "d"), heights, false);
    expect(slots.get("d")).toMatchObject({ offset: 0, scale: 1, height: 70, contentHidden: false });
    expect(slots.get("c")).toMatchObject({
      offset: STACK.peek,
      scale: 1 - STACK.shrink,
      height: 70,
      contentHidden: true,
      hidden: false,
    });
    expect(slots.get("b")).toMatchObject({ offset: 2 * STACK.peek, hidden: false });
    expect(slots.get("a")).toMatchObject({ hidden: true });
    expect(slots.get("d")!.zIndex).toBeGreaterThan(slots.get("c")!.zIndex);
  });

  it("lists them at full height when expanded", () => {
    const slots = layoutStack(entries("a", "b", "c"), heights, true);
    expect(slots.get("c")).toMatchObject({ offset: 0, height: 60, scale: 1 });
    expect(slots.get("b")).toMatchObject({ offset: 60 + STACK.gap, height: 50, scale: 1 });
    expect(slots.get("a")).toMatchObject({
      offset: 60 + 50 + 2 * STACK.gap,
      height: 40,
      contentHidden: false,
    });
  });

  it("lets older toasts move up while a closing one fades in place", () => {
    const before = layoutStack(entries("a", "b", "c"), heights, true);
    const after = layoutStack(entries("a", "!b", "c"), heights, true);
    expect(after.get("b")).toEqual(before.get("b"));
    expect(after.get("a")!.offset).toBe(before.get("b")!.offset);
  });

  it("brings the next toast to the front when the newest closes", () => {
    const slots = layoutStack(entries("a", "b", "!c"), heights, false);
    expect(slots.get("c")).toMatchObject({ offset: 0, height: 60, contentHidden: false });
    expect(slots.get("b")).toMatchObject({ offset: 0, height: 50, contentHidden: false });
    expect(slots.get("a")).toMatchObject({ offset: STACK.peek, height: 50 });
  });
});
