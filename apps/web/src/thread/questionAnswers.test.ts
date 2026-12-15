import type { RuntimeQuestion } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { canSubmit, toAnswers, toggleValue } from "./questionAnswers.ts";

const single: RuntimeQuestion = {
  key: "q0",
  kind: "single",
  allowOther: true,
  options: [
    { value: "a", label: "A" },
    { value: "b", label: "B" },
  ],
};
const multi: RuntimeQuestion = { ...single, key: "q1", kind: "multi" };

describe("question answers", () => {
  it("single select replaces the pick and a second click clears it", () => {
    let draft = toggleValue(single, { values: [], other: "" }, "a");
    expect(draft.values).toEqual(["a"]);
    draft = toggleValue(single, draft, "b");
    expect(draft.values).toEqual(["b"]);
    draft = toggleValue(single, draft, "b");
    expect(draft.values).toEqual([]);
  });

  it("multi select toggles each option", () => {
    let draft = toggleValue(multi, { values: [], other: "" }, "b");
    draft = toggleValue(multi, draft, "a");
    expect(draft.values).toEqual(["b", "a"]);
    draft = toggleValue(multi, draft, "b");
    expect(draft.values).toEqual(["a"]);
  });

  it("builds answers for the filled questions only, in option order, with trimmed text", () => {
    expect(
      toAnswers([single, multi], {
        q1: { values: ["b", "a"], other: "  more  " },
      }),
    ).toEqual([{ key: "q1", values: ["a", "b"], other: "more" }]);
  });

  it("blocks submit until required questions have an answer", () => {
    const required = { ...single, required: true };
    expect(canSubmit([required], {})).toBe(false);
    expect(canSubmit([required], { q0: { values: [], other: " " } })).toBe(false);
    expect(canSubmit([required], { q0: { values: [], other: "x" } })).toBe(true);
    expect(canSubmit([single], {})).toBe(true);
  });
});
