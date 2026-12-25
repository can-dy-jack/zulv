import { describe, expect, it } from "vite-plus/test";
import { parseQoderSessionCredits } from "./acpQoder.ts";

describe("parseQoderSessionCredits", () => {
  it("reads the session total from a real Qoder CLI 1.2.4 prompt response", () => {
    expect(
      parseQoderSessionCredits({
        quota: {
          token_count: {
            input_tokens: 0,
            output_tokens: 0,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
          model_usage: [{ model: "auto", token_count: { input_tokens: 0, output_tokens: 0 } }],
          total_credits: 0.3146883416571429,
          credits_by_model: { auto: 0.3146883416571429 },
        },
      }),
    ).toBe(0.3146883416571429);
    expect(parseQoderSessionCredits({ quota: { total_credits: 0 } })).toBe(0);
  });

  it("ignores incomplete history and missing or broken totals", () => {
    expect(
      parseQoderSessionCredits({ quota: { credits_history_incomplete: true, total_credits: 1.5 } }),
    ).toBeNull();
    expect(parseQoderSessionCredits({ quota: { model_usage: [] } })).toBeNull();
    expect(parseQoderSessionCredits({ quota: { total_credits: "1" } })).toBeNull();
    expect(parseQoderSessionCredits({ quota: { total_credits: -1 } })).toBeNull();
    expect(parseQoderSessionCredits({})).toBeNull();
    expect(parseQoderSessionCredits(undefined)).toBeNull();
  });
});
