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
const omp: GroupSubject[] = [
  { id: "omp", command: ["omp", "acp"] },
  { id: "mine", command: ["/home/me/.local/bin/omp", "acp"] },
];
const fx: GroupSubject[] = [
  { id: "fx", command: ["fx", "acp"] },
  { id: "mine", command: ["/home/me/.fx/bin/fx", "acp"] },
];
const commandCode: GroupSubject[] = [
  { id: "commandcode", command: ["cmd", "acp"] },
  { id: "mine", command: ["/home/me/bin/command-code", "acp"] },
];
const junie: GroupSubject[] = [
  { id: "junie", base: "junie", command: ["junie", "--acp=true"] },
  { id: "mine", command: ["/Users/me/.local/bin/junie", "--acp=true"] },
];
const hermes: GroupSubject[] = [
  { id: "hermes", command: ["hermes", "acp"] },
  { id: "mine", command: ["/home/me/.local/bin/hermes", "acp"] },
];
const kiro: GroupSubject[] = [
  { id: "kiro", command: ["kiro-cli", "acp"] },
  { id: "mine", base: "kiro", command: ["kiro", "acp"] },
];
const qoder: GroupSubject[] = [
  { id: "qoder", base: "qoder", command: ["qodercli", "--acp"] },
  { id: "mine", command: ["/home/me/.local/bin/qodercli", "--acp"] },
  { id: "npxQoder", command: ["npx", "-y", "@qoder-ai/qodercli@1.1.111", "--acp"] },
];
const others: GroupSubject[] = [
  { id: "win", command: ["cmd.exe", "/c", "tool"] },
  { id: "codex", command: ["codex"] },
  { id: "pi-acp", kind: "acp", command: ["pi-acp"] },
];

describe("modelGrouperOf", () => {
  it("applies to Factory, Devin, opencode, pi, omp, fx, Command Code, Hermes, Kiro and Qoder agents only", () => {
    for (const agent of [
      ...factory,
      ...devin,
      ...opencode,
      ...pi,
      ...omp,
      ...fx,
      ...commandCode,
      ...hermes,
      ...kiro,
      ...qoder,
    ])
      expect(modelGrouperOf(agent)).toBeTypeOf("function");
    for (const agent of [...junie, ...others]) expect(modelGrouperOf(agent)).toBeUndefined();
  });
});

describe("modelNamerOf", () => {
  it("applies to Devin, opencode, fx, Junie and Hermes agents only", () => {
    for (const agent of [...devin, ...opencode, ...fx])
      expect(modelNamerOf(agent)).toBeTypeOf("function");
    for (const agent of [...factory, ...pi, ...omp, ...commandCode, ...others])
      expect(modelNamerOf(agent)).toBeUndefined();
  });
});
