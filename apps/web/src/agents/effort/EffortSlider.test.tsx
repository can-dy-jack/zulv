import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { EffortSlider } from "./EffortSlider.tsx";
import { EFFORT_VARIANTS, type EffortOption } from "./types.ts";

const OPTIONS: ReadonlyArray<EffortOption> = [
  { id: "minimal", label: "极低" },
  { id: "low", label: "低" },
  { id: "medium", label: "中" },
  { id: "high", label: "高" },
  { id: "xhigh", label: "超高" },
];

describe("EffortSlider", () => {
  it.each(EFFORT_VARIANTS)(
    "renders $id with accessible slider attributes",
    ({ id, orientation }) => {
      const html = renderToStaticMarkup(
        <EffortSlider
          variant={id}
          options={OPTIONS}
          value="high"
          ariaLabel="思考强度"
          onChange={() => {}}
        />,
      );
      expect(html).toContain(`data-effort-variant="${id}"`);
      if (id === "plainList") {
        expect(html).toContain('role="radiogroup"');
        expect(html).toContain('role="radio"');
        expect(html).toContain('aria-checked="true"');
        expect(html).toContain('data-active="true"');
      } else {
        expect(html).toContain('role="slider"');
        expect(html).toContain('aria-valuemin="0"');
        expect(html).toContain('aria-valuemax="4"');
        expect(html).toContain('aria-valuenow="3"');
        expect(html).toContain('aria-valuetext="高"');
        if (orientation === "vertical") expect(html).toContain('aria-orientation="vertical"');
      }
    },
  );

  it("supports custom accent color, compact mode, and disabled state", () => {
    const html = renderToStaticMarkup(
      <EffortSlider
        variant="capsulePill"
        options={OPTIONS}
        value="medium"
        accentColor="#d97757"
        compact
        disabled
        onChange={() => {}}
      />,
    );
    expect(html).toContain("--effort-accent:#d97757");
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain('tabindex="-1"');
  });

  it.each(EFFORT_VARIANTS)(
    "renders $id cleanly in unset state without ariaLabel or matching option",
    ({ id }) => {
      for (const value of ["", "unknown"]) {
        const html = renderToStaticMarkup(
          <EffortSlider variant={id} options={OPTIONS} value={value} onChange={() => {}} />,
        );
        expect(html).toContain(`data-effort-variant="${id}"`);
        expect(html).toContain('data-unset="true"');
        expect(html).not.toContain('data-active="true"');
      }
    },
  );

  it("renders nothing when options are empty", () => {
    const html = renderToStaticMarkup(
      <EffortSlider variant="nebulaDrift" options={[]} value="" onChange={() => {}} />,
    );
    expect(html).toBe("");
  });
});
