import { describe, expect, it } from "vite-plus/test";
import { modelGrouperOf, modelNamerOf, type GroupSubject } from "./index.ts";

const factory: GroupSubject[] = [
  { id: "factory-droid", base: "factory-droid", command: ["npx", "droid@1.33.0"] },
  { id: "mine", command: ["/opt/bin/droid", "exec"] },
];
const devin: GroupSubject[] = [
  { id: "devin", command: ["devin", "acp"] },
  { id: "mine", command: ["/usr/local/bin/devin", "acp"] },
];
const opencode: GroupSubject[] = [
  { id: "opencode", base: "opencode", command: ["opencode", "acp"] },
  { id: "mine", command: ["/home/me/.opencode/bin/opencode", "acp"] },
];
const pi: GroupSubject[] = [
  { id: "pi", kind: "pi", command: ["pi"] },
  { id: "mine", kind: "pi", command: ["/opt/wrapper", "x"] },
];
const others: GroupSubject[] = [
  { id: "codex", command: ["codex"] },
  { id: "x", base: "kiro", command: ["kiro", "acp"] },
  { id: "pi-acp", kind: "acp", command: ["pi-acp"] },
];

describe("modelGrouperOf", () => {
  it("applies to Factory, opencode and pi agents only", () => {
    for (const agent of [...factory, ...opencode, ...pi])
      expect(modelGrouperOf(agent)).toBeTypeOf("function");
    for (const agent of [...devin, ...others]) expect(modelGrouperOf(agent)).toBeUndefined();
  });
});

describe("modelNamerOf", () => {
  it("applies to Devin and opencode agents only", () => {
    for (const agent of [...devin, ...opencode]) expect(modelNamerOf(agent)).toBeTypeOf("function");
    for (const agent of [...factory, ...pi, ...others]) expect(modelNamerOf(agent)).toBeUndefined();
  });
});
