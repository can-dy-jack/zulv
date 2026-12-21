import { describe, expect, it } from "vite-plus/test";
import { parseFormElicitation } from "./acpElicitation.ts";

describe("parseFormElicitation", () => {
  it("reads Claude's AskUserQuestion form: select, multi-select and the _custom companion", () => {
    const form = parseFormElicitation({
      mode: "form",
      message: "Please answer the following questions.",
      requestedSchema: {
        properties: {
          question_0: {
            type: "string",
            title: "Store",
            description: "Which?",
            oneOf: [{ const: "Redis", title: "Redis", description: "cache" }, { const: "SQLite" }],
          },
          question_0_custom: { type: "string", title: "Other" },
          question_1: {
            type: "array",
            items: { anyOf: [{ const: "a", title: "A" }] },
          },
        },
      },
    });
    expect(form.title).toBe("Please answer the following questions.");
    expect(form.questions).toEqual([
      {
        key: "question_0",
        header: "Store",
        prompt: "Which?",
        kind: "single",
        options: [
          { value: "Redis", label: "Redis", description: "cache" },
          { value: "SQLite", label: "SQLite" },
        ],
        allowOther: true,
      },
      {
        key: "question_1",
        kind: "multi",
        options: [{ value: "a", label: "A" }],
        allowOther: false,
      },
    ]);
    expect(
      form.result("submit", [
        { key: "question_0", values: ["SQLite"], other: " note " },
        { key: "question_1", values: ["a"] },
        { key: "bogus", values: ["x"] },
      ]),
    ).toEqual({
      action: "accept",
      content: { question_0: "SQLite", question_0_custom: "note", question_1: ["a"] },
    });
    expect(form.result("skip", undefined)).toEqual({ action: "decline" });
    expect(form.result("anything-else", undefined)).toEqual({ action: "cancel" });
  });

  it("reads omp's ask form: the __other companion is the question's 'other' box", () => {
    const form = parseFormElicitation({
      mode: "form",
      message: "Which store?",
      requestedSchema: {
        properties: {
          q0: {
            type: "string",
            title: "Which store?",
            oneOf: [
              { const: "Redis", title: "Redis" },
              { const: "SQLite", title: "SQLite" },
            ],
            default: "Redis",
          },
          q0__other: { type: "string", title: "Other (type your own)" },
        },
      },
    });
    expect(form.questions).toEqual([
      {
        key: "q0",
        header: "Which store?",
        kind: "single",
        options: [
          { value: "Redis", label: "Redis" },
          { value: "SQLite", label: "SQLite" },
        ],
        allowOther: true,
      },
    ]);
    expect(form.result("submit", [{ key: "q0", values: [], other: "Postgres" }])).toEqual({
      action: "accept",
      content: { q0__other: "Postgres" },
    });
  });

  it("maps enum, boolean, number and plain text fields and converts them back", () => {
    const form = parseFormElicitation({
      requestedSchema: {
        properties: {
          color: { type: "string", enum: ["red", "blue"], enumNames: ["Red", "Blue"] },
          ok: { type: "boolean", title: "Sure?" },
          count: { type: "integer", title: "How many" },
          name: { type: "string", title: "Name" },
        },
        required: ["name"],
      },
    });
    expect(form.questions.map((q) => [q.key, q.kind, q.allowOther, q.required ?? false])).toEqual([
      ["color", "single", false, false],
      ["ok", "single", false, false],
      ["count", "text", true, false],
      ["name", "text", true, true],
    ]);
    expect(form.questions[0]!.options[0]).toEqual({ value: "red", label: "Red" });
    expect(
      form.result("submit", [
        { key: "color", values: ["blue"] },
        { key: "ok", values: ["true"] },
        { key: "count", values: [], other: "3" },
        { key: "name", values: [], other: "Ada" },
      ]),
    ).toEqual({ action: "accept", content: { color: "blue", ok: true, count: 3, name: "Ada" } });
  });

  it("ignores values that are not among the options", () => {
    const form = parseFormElicitation({
      requestedSchema: { properties: { q: { type: "string", enum: ["a"] } } },
    });
    expect(form.result("submit", [{ key: "q", values: ["zzz"] }])).toEqual({
      action: "accept",
      content: {},
    });
  });
});
