import { describe, expect, it } from "vite-plus/test";
import { compactCommandText, parseCompactReply } from "./acpCompact.ts";

describe("parseCompactReply", () => {
  it("reads omp's success lines, with or without token counts", () => {
    expect(parseCompactReply("Compacted. Tokens: 30000 -> 5000 (saved 25000).")).toEqual({
      status: "completed",
      tokensBefore: 30_000,
      tokensAfter: 5000,
    });
    expect(parseCompactReply("Soft compacted.")).toEqual({ status: "completed" });
    expect(parseCompactReply("Handed off. Tokens: 9000 -> 9100 (saved -100).")).toMatchObject({
      status: "completed",
      tokensAfter: 9100,
    });
  });

  it("reads the lines that mean nothing was compacted", () => {
    for (const line of [
      "Nothing to compact (session too small)",
      "Already compacted",
      "Nothing to compact with smolscan (fewer than 2 turns)",
      "/compact shake does not take focus instructions.",
      "Compaction cancelled",
      "Server compaction cancelled: aborted by user",
    ])
      expect(parseCompactReply(line)).toEqual({ status: "cancelled", error: line });
    expect(parseCompactReply("Compaction failed: no available model")).toEqual({
      status: "failed",
      error: "no available model",
    });
  });

  it("ignores ordinary text", () => {
    expect(parseCompactReply("Compacted the list as you asked.")).toBeNull();
    expect(parseCompactReply("Here is a summary")).toBeNull();
  });
});

describe("compactCommandText", () => {
  const OMP_HINT = "[remote|snapcompact|handoff|shake|smolscan|soft] [focus]";

  it("keeps instructions that would be read as a compaction method whole", () => {
    expect(compactCommandText("compact", "soft tone, keep the API notes", OMP_HINT)).toBe(
      "/compact Focus: soft tone, keep the API notes",
    );
    expect(compactCommandText("compact", "keep the API notes", OMP_HINT)).toBe(
      "/compact keep the API notes",
    );
    expect(compactCommandText("compact", "  ", OMP_HINT)).toBe("/compact");
    expect(compactCommandText("compact", undefined, OMP_HINT)).toBe("/compact");
  });

  it("leaves other agents' hints alone", () => {
    expect(compactCommandText("compact", "instructions first", "[instructions]")).toBe(
      "/compact instructions first",
    );
    expect(compactCommandText("compact", "soft please", "instructions")).toBe(
      "/compact soft please",
    );
  });
});
