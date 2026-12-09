import { describe, expect, it } from "vite-plus/test";
import { listTimeZones, timeZoneOffset } from "./timeZones.ts";

const summer = new Date("2026-07-01T12:00:00Z");
const winter = new Date("2026-01-01T12:00:00Z");

describe("timeZoneOffset", () => {
  it("reads the offset at the given moment, so daylight saving shows up", () => {
    expect(timeZoneOffset("Asia/Shanghai", summer)).toBe("GMT+8");
    expect(timeZoneOffset("America/New_York", summer)).toBe("GMT-4");
    expect(timeZoneOffset("America/New_York", winter)).toBe("GMT-5");
  });

  it("returns an empty string for an unknown zone", () => {
    expect(timeZoneOffset("Mars/Olympus", summer)).toBe("");
  });
});

describe("listTimeZones", () => {
  it("lists UTC first, then the rest alphabetically, each with its offset", () => {
    const zones = listTimeZones(summer);
    expect(zones[0]?.value).toBe("UTC");
    expect(zones[0]?.label).toMatch(/^UTC \(GMT/);
    expect(zones.find((zone) => zone.value === "Asia/Shanghai")?.label).toBe(
      "Asia/Shanghai (GMT+8)",
    );
    const rest = zones.slice(1).map((zone) => zone.value);
    expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b)));
    expect(new Set(rest).size).toBe(rest.length);
  });

  it("adds a saved zone the browser does not list, but not the system marker", () => {
    const values = listTimeZones(summer, ["system", "Asia/Calcutta", "UTC"]).map((z) => z.value);
    expect(values).not.toContain("system");
    expect(values.filter((value) => value === "UTC")).toHaveLength(1);
    expect(values).toContain("Asia/Calcutta");
  });
});
