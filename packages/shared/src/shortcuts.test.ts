import { describe, expect, it } from "vite-plus/test";
import { parseChord, SHORTCUTS, toAccelerator } from "./shortcuts.ts";

describe("shortcuts", () => {
  it("parses chords, including keys that are symbols", () => {
    expect(parseChord("mod+,")).toEqual({ mod: true, shift: false, key: "," });
    expect(parseChord("mod+shift+o")).toEqual({ mod: true, shift: true, key: "o" });
  });

  it("converts chords to Electron accelerators", () => {
    expect(toAccelerator("mod+shift+o")).toBe("CmdOrCtrl+Shift+O");
    expect(toAccelerator("mod+,")).toBe("CmdOrCtrl+,");
    expect(toAccelerator("mod+[")).toBe("CmdOrCtrl+[");
    expect(toAccelerator("mod++")).toBe("CmdOrCtrl+Plus");
  });

  it("has no two commands on the same chord", () => {
    const keys = Object.values(SHORTCUTS).map((shortcut) => shortcut.keys);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
