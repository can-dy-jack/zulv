import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import "../i18n/index.ts";
import { EFFORT_VARIANTS } from "../agents/effort/types.ts";
import { EffortLabPage } from "./EffortLabPage.tsx";

describe("EffortLabPage", () => {
  it("renders all six effort slider designs and the model picker preview", () => {
    const html = renderToStaticMarkup(<EffortLabPage />);
    for (const variant of EFFORT_VARIANTS) {
      expect(html).toContain(`data-effort-card="${variant.id}"`);
      expect(html).toContain(`data-effort-variant="${variant.id}"`);
    }
    expect(html).toContain('role="tablist"');
    expect(html).toContain('data-density="compact"');
  });
});
