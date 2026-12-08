import type { AgentModel } from "@zulv/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import "../i18n/index.ts";
import { TooltipProvider } from "../ui/Tooltip.tsx";
import { ThinkingColumn } from "./ThinkingColumn.tsx";

const model = (thinkingLevels?: { id: string }[], reasoning?: boolean): AgentModel => ({
  id: "m",
  name: "M",
  capabilities: {
    ...(thinkingLevels === undefined ? {} : { thinkingLevels }),
    ...(reasoning === undefined ? {} : { reasoning }),
  },
});

const render = (props: Partial<Parameters<typeof ThinkingColumn>[0]>) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <ThinkingColumn
        model={undefined}
        modelLabel="M"
        level={null}
        onPick={() => {}}
        disabled={false}
        onLeave={() => {}}
        {...props}
      />
    </TooltipProvider>,
  );

describe("ThinkingColumn", () => {
  const levels = model([{ id: "off" }, { id: "low" }, { id: "high" }]);

  it("lists the model's levels and marks the chosen one", () => {
    const html = render({ model: levels, level: "high" });
    expect(html.match(/data-thinking-level=/g)).toHaveLength(3);
    expect(html).toMatch(/aria-checked="true"[^>]*data-thinking-level="[^"]*"/);
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
  });

  it("shows the default row, selected, until a level was chosen", () => {
    const html = render({ model: levels, level: null });
    expect(html.match(/data-thinking-level=/g)).toHaveLength(4);
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
  });

  it("explains why there is nothing to choose instead of disappearing", () => {
    expect(render({ model: model([{ id: "off" }]) })).toContain('data-thinking-note="none"');
    expect(render({ model: model(undefined, false) })).toContain('data-thinking-note="none"');
    expect(render({ model: undefined })).toContain('data-thinking-note="unknown"');
    expect(render({ model: model() })).toContain('data-thinking-note="unknown"');
  });

  it("disables the rows when the picker is read-only", () => {
    const html = render({ model: levels, level: "low", disabled: true });
    expect(html.match(/<button[^>]*disabled/g)).toHaveLength(3);
  });

  it("adds the context sizes below the levels only when the model offers two or more", () => {
    const sized: AgentModel = {
      id: "m",
      name: "M",
      capabilities: { thinkingLevels: [{ id: "low" }], contextWindows: [200_000, 1_000_000] },
    };
    const html = render({
      model: sized,
      level: "low",
      context: { value: 1_000_000, onPick: () => {} },
    });
    expect(html).toContain("data-context-windows");
    expect(html).toContain(">1M<");
    expect(html.match(/aria-checked="true"/g)).toHaveLength(2);
    const single = { ...sized, capabilities: { contextWindows: [200_000] } };
    expect(render({ model: single, context: { value: null, onPick: () => {} } })).not.toContain(
      "data-context-windows",
    );
  });
});
