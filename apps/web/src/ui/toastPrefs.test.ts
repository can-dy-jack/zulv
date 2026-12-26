import { describe, expect, it } from "vite-plus/test";
import { createToastPrefs, DEFAULT_TOAST_POSITION, TOAST_PREFERENCE_KEY } from "./toastPrefs.ts";

const storageWith = (value: string | null) => {
  const map = new Map<string, string>(value === null ? [] : [[TOAST_PREFERENCE_KEY, value]]);
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, next: string) => void map.set(key, next),
  };
};

describe("toast position preference", () => {
  it("defaults to the top center", () => {
    expect(DEFAULT_TOAST_POSITION).toBe("top-center");
    for (const saved of [null, "not json", "null", '{"position":"middle"}'])
      expect(createToastPrefs({ storage: storageWith(saved) }).store.getState()).toBe(
        DEFAULT_TOAST_POSITION,
      );
  });

  it("remembers the chosen position", () => {
    const storage = storageWith(null);
    createToastPrefs({ storage }).setPosition("bottom-right");
    expect(createToastPrefs({ storage }).store.getState()).toBe("bottom-right");
  });
});
