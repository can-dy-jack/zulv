import { describe, expect, it } from "vite-plus/test";
import {
  createDateTimeController,
  DATE_TIME_KEY,
  DEFAULT_DATE_TIME_PREFERENCES,
} from "./dateTimeController.ts";

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    storage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    },
  };
}

describe("date-time controller", () => {
  it("defaults to following the system and the interface language", () => {
    const { storage } = fakeStorage();
    expect(createDateTimeController(storage).store.getState()).toEqual(
      DEFAULT_DATE_TIME_PREFERENCES,
    );
  });

  it("persists each choice and keeps the other field", () => {
    const { storage, data } = fakeStorage();
    const controller = createDateTimeController(storage);
    controller.setTimeZone("Asia/Tokyo");
    controller.setHourCycle("h12");
    controller.setDateStyle("iso");
    const expected = { timeZone: "Asia/Tokyo", hourCycle: "h12", dateStyle: "iso" };
    expect(controller.store.getState()).toEqual(expected);
    expect(JSON.parse(data.get(DATE_TIME_KEY)!)).toEqual(expected);
  });

  it("restores a saved preference", () => {
    const { storage } = fakeStorage({
      [DATE_TIME_KEY]: JSON.stringify({ timeZone: "UTC", hourCycle: "h23", dateStyle: "dmy" }),
    });
    expect(createDateTimeController(storage).store.getState()).toEqual({
      timeZone: "UTC",
      hourCycle: "h23",
      dateStyle: "dmy",
    });
  });

  it("goes back to following the system when set to system or auto", () => {
    const { storage } = fakeStorage({
      [DATE_TIME_KEY]: JSON.stringify({ timeZone: "UTC", hourCycle: "h23", dateStyle: "dmy" }),
    });
    const controller = createDateTimeController(storage);
    controller.setTimeZone("system");
    controller.setHourCycle("auto");
    controller.setDateStyle("auto");
    expect(controller.store.getState()).toEqual(DEFAULT_DATE_TIME_PREFERENCES);
  });

  it("ignores bad stored values field by field", () => {
    for (const bad of ["not json", "42", "null", '"UTC"'])
      expect(
        createDateTimeController(fakeStorage({ [DATE_TIME_KEY]: bad }).storage).store.getState(),
      ).toEqual(DEFAULT_DATE_TIME_PREFERENCES);
    const { storage } = fakeStorage({
      [DATE_TIME_KEY]: JSON.stringify({ timeZone: "Mars/Olympus", hourCycle: "h12" }),
    });
    expect(createDateTimeController(storage).store.getState()).toEqual({
      ...DEFAULT_DATE_TIME_PREFERENCES,
      hourCycle: "h12",
    });
  });

  it("ignores unsupported values from the UI", () => {
    const { storage, data } = fakeStorage();
    const controller = createDateTimeController(storage);
    controller.setTimeZone("Mars/Olympus");
    controller.setTimeZone("");
    controller.setHourCycle("h24");
    controller.setDateStyle("full");
    expect(controller.store.getState()).toEqual(DEFAULT_DATE_TIME_PREFERENCES);
    expect(data.has(DATE_TIME_KEY)).toBe(false);
  });
});
