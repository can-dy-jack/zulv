import { describe, expect, it } from "vite-plus/test";
import { ultracodeCommand, ultracodeSupported } from "./acpUltracode.ts";

const effort = (hint: string) => ({ name: "effort", input: { hint } });
const levels = (...ids: string[]) => ids.map((id) => ({ id }));

describe("ultracodeSupported", () => {
  it("needs the /effort hint to mention ultracode and the model to have xhigh", () => {
    const hint = "<low|medium|high|xhigh|max|auto|ultracode [on|off]>";
    expect(ultracodeSupported([effort(hint)], levels("low", "xhigh"))).toBe(true);
    expect(ultracodeSupported([effort(hint)], levels("low", "high"))).toBe(false);
    expect(ultracodeSupported([effort("<low|medium|high>")], levels("xhigh"))).toBe(false);
    expect(ultracodeSupported([{ name: "effort" }], levels("xhigh"))).toBe(false);
    expect(ultracodeSupported([{ name: "model", input: { hint } }], levels("xhigh"))).toBe(false);
    expect(ultracodeSupported(null, levels("xhigh"))).toBe(false);
  });
});

describe("ultracodeCommand", () => {
  it("spells the on and off forms", () => {
    expect(ultracodeCommand(true)).toBe("/effort ultracode on");
    expect(ultracodeCommand(false)).toBe("/effort ultracode off");
  });
});
