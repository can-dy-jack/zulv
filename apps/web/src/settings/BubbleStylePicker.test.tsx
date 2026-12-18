import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import "../i18n/index.ts";
import {
  BUBBLE_STYLES,
  bubbleStyleController,
  DEFAULT_BUBBLE_STYLE,
} from "../thread/bubbleStyle.ts";
import { BubbleStylePicker } from "./BubbleStylePicker.tsx";

describe("BubbleStylePicker", () => {
  it("renders a miniature preview radio card for each of the 7 bubble styles", () => {
    bubbleStyleController.setStyle(DEFAULT_BUBBLE_STYLE);
    const html = renderToStaticMarkup(<BubbleStylePicker />);
    expect(html).toContain('role="radiogroup"');
    for (const style of BUBBLE_STYLES) {
      expect(html).toContain(`data-bubble-style="${style}"`);
    }
    expect(html).toContain('aria-checked="true"');
  });

  it("marks the newly selected bubble style as checked", () => {
    bubbleStyleController.setStyle("aurora-rim");
    try {
      const html = renderToStaticMarkup(<BubbleStylePicker />);
      expect(html).toMatch(/aria-checked="true"[\s\S]*?data-bubble-style="aurora-rim"/);
    } finally {
      bubbleStyleController.setStyle(DEFAULT_BUBBLE_STYLE);
    }
  });
});
