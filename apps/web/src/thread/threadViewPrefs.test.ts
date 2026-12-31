import { describe, expect, it } from "vite-plus/test";
import {
  createThreadViewPrefsController,
  DEFAULT_THREAD_VIEW_PREFERENCE,
  parseThreadViewPreference,
  THREAD_VIEW_PREFERENCE_KEY,
} from "./threadViewPrefs.ts";

const memoryStorage = () => {
  const map = new Map<string, string>();
  return {
    map,
    storage: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
    },
  };
};

describe("parseThreadViewPreference", () => {
  it("默认值:熊猫关闭,其余开启", () => {
    expect(DEFAULT_THREAD_VIEW_PREFERENCE).toEqual({
      outline: true,
      outlineSide: "left",
      scrollToBottom: true,
      usage: true,
      details: true,
      detailsExpanded: true,
      detailsLayout: "float",
      usageCollapsed: [],
      planCollapsed: false,
      mascot: false,
      mascotSpot: { kind: "composer", ratio: null },
    });
    expect(parseThreadViewPreference(null)).toEqual(DEFAULT_THREAD_VIEW_PREFERENCE);
    expect(parseThreadViewPreference("yes")).toEqual(DEFAULT_THREAD_VIEW_PREFERENCE);
    expect(parseThreadViewPreference({})).toEqual(DEFAULT_THREAD_VIEW_PREFERENCE);
    expect(parseThreadViewPreference({ outline: "no" })).toEqual(DEFAULT_THREAD_VIEW_PREFERENCE);
  });

  it("接受明确的布尔值,缺的字段回退默认", () => {
    expect(parseThreadViewPreference({ outline: false })).toEqual({
      outline: false,
      outlineSide: "left",
      scrollToBottom: true,
      usage: true,
      details: true,
      detailsExpanded: true,
      detailsLayout: "float",
      usageCollapsed: [],
      planCollapsed: false,
      mascot: false,
      mascotSpot: { kind: "composer", ratio: null },
    });
    expect(parseThreadViewPreference({ scrollToBottom: false })).toEqual({
      outline: true,
      outlineSide: "left",
      scrollToBottom: false,
      usage: true,
      details: true,
      detailsExpanded: true,
      detailsLayout: "float",
      usageCollapsed: [],
      planCollapsed: false,
      mascot: false,
      mascotSpot: { kind: "composer", ratio: null },
    });
    expect(parseThreadViewPreference({ usage: false })).toEqual({
      outline: true,
      outlineSide: "left",
      scrollToBottom: true,
      usage: false,
      details: true,
      detailsExpanded: true,
      detailsLayout: "float",
      usageCollapsed: [],
      planCollapsed: false,
      mascot: false,
      mascotSpot: { kind: "composer", ratio: null },
    });
    expect(parseThreadViewPreference({ usage: "no" }).usage).toBe(true);
    expect(parseThreadViewPreference({ mascot: true }).mascot).toBe(true);
    expect(parseThreadViewPreference({ mascot: "yes" }).mascot).toBe(false);
    expect(parseThreadViewPreference({ details: false, detailsExpanded: false })).toMatchObject({
      details: false,
      detailsExpanded: false,
    });
    expect(parseThreadViewPreference({ detailsExpanded: 1 }).detailsExpanded).toBe(true);
    expect(parseThreadViewPreference({ detailsLayout: "push" }).detailsLayout).toBe("push");
    expect(parseThreadViewPreference({ detailsLayout: "side" }).detailsLayout).toBe("float");
    expect(
      parseThreadViewPreference({ usageCollapsed: ["cost", "bogus", "tokens"] }).usageCollapsed,
    ).toEqual(["tokens", "cost"]);
    expect(parseThreadViewPreference({ usageCollapsed: "cost" }).usageCollapsed).toEqual([]);
    expect(parseThreadViewPreference({ planCollapsed: true }).planCollapsed).toBe(true);
    expect(parseThreadViewPreference({ planCollapsed: "yes" }).planCollapsed).toBe(false);
  });
});

describe("threadViewPrefsController", () => {
  it("从默认值起,记住改动", () => {
    const { map, storage } = memoryStorage();
    const controller = createThreadViewPrefsController({ storage });
    expect(controller.store.getState()).toEqual(DEFAULT_THREAD_VIEW_PREFERENCE);

    controller.setOutline(false);
    expect(controller.store.getState()).toEqual({
      outline: false,
      outlineSide: "left",
      scrollToBottom: true,
      usage: true,
      details: true,
      detailsExpanded: true,
      detailsLayout: "float",
      usageCollapsed: [],
      planCollapsed: false,
      mascot: false,
      mascotSpot: { kind: "composer", ratio: null },
    });
    expect(JSON.parse(map.get(THREAD_VIEW_PREFERENCE_KEY) ?? "")).toEqual({
      outline: false,
      outlineSide: "left",
      scrollToBottom: true,
      usage: true,
      details: true,
      detailsExpanded: true,
      detailsLayout: "float",
      usageCollapsed: [],
      planCollapsed: false,
      mascot: false,
      mascotSpot: { kind: "composer", ratio: null },
    });

    controller.setScrollToBottom(false);
    controller.setUsage(false);
    controller.setDetailsExpanded(false);
    expect(createThreadViewPrefsController({ storage }).store.getState().detailsExpanded).toBe(
      false,
    );
    controller.setDetailsExpanded(true);
    controller.setDetailsLayout("push");
    expect(createThreadViewPrefsController({ storage }).store.getState().detailsLayout).toBe(
      "push",
    );
    controller.setDetailsLayout("float");
    controller.setUsageBlockOpen("activity", false);
    controller.setUsageBlockOpen("tokens", false);
    controller.setUsageBlockOpen("activity", true);
    expect(controller.store.getState().usageCollapsed).toEqual(["tokens"]);
    controller.setUsageBlockOpen("tokens", true);
    controller.setPlanCollapsed(true);
    expect(createThreadViewPrefsController({ storage }).store.getState().planCollapsed).toBe(true);
    controller.setPlanCollapsed(false);
    controller.setMascot(true);
    controller.setMascotSpot({ kind: "new-thread" });
    expect(createThreadViewPrefsController({ storage }).store.getState().mascotSpot).toEqual({
      kind: "new-thread",
    });
    // 藏起来时回默认位置,按钮不会一直被占着
    controller.setMascot(false);
    expect(createThreadViewPrefsController({ storage }).store.getState().mascot).toBe(false);
    const again = createThreadViewPrefsController({ storage });
    expect(again.store.getState()).toEqual({
      outline: false,
      outlineSide: "left",
      scrollToBottom: false,
      usage: false,
      details: true,
      detailsExpanded: true,
      detailsLayout: "float",
      usageCollapsed: [],
      planCollapsed: false,
      mascot: false,
      mascotSpot: { kind: "composer", ratio: null },
    });
  });

  it("坏数据当作没设过", () => {
    const { map, storage } = memoryStorage();
    map.set(THREAD_VIEW_PREFERENCE_KEY, "{not json");
    expect(createThreadViewPrefsController({ storage }).store.getState()).toEqual(
      DEFAULT_THREAD_VIEW_PREFERENCE,
    );
  });

  it("值没变时不通知", () => {
    const { storage } = memoryStorage();
    const controller = createThreadViewPrefsController({ storage });
    let calls = 0;
    const unsubscribe = controller.store.subscribe(() => calls++);
    controller.setOutline(true);
    expect(calls).toBe(0);
    controller.setOutline(false);
    controller.setOutline(false);
    expect(calls).toBe(1);
    unsubscribe();
  });
});
