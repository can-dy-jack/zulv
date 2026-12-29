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

  it("renders the verticalFader effort slider by default and marks the active level", () => {
    const html = render({ model: levels, level: "high" });
    expect(html).toContain('data-effort-variant="verticalFader"');
    expect(html).toContain('role="slider"');
    expect(html).not.toContain("data-thinking-default");
    expect(html).toContain('aria-valuenow="2"');
    expect(html.match(/data-active="true"/g)?.length).toBeGreaterThanOrEqual(1);
  });

  it("shows the default indicator and unset slider state when level is null", () => {
    const html = render({ model: levels, level: null });
    expect(html).toContain('data-thinking-default="true"');
    expect(html).toContain('data-unset="true"');
    expect(html).not.toContain('data-active="true"');
  });

  it("supports switching slider variants and custom accent colors", () => {
    const html = render({
      model: levels,
      level: "low",
      variant: "capsulePill",
      accentColor: "#d97757",
    });
    expect(html).toContain('data-effort-variant="capsulePill"');
    expect(html).toContain("--effort-accent:#d97757");

    const plainHtml = render({
      model: levels,
      level: "high",
      variant: "plainList",
      accentColor: "#9046ff",
    });
    expect(plainHtml).toContain('data-effort-variant="plainList"');
    expect(plainHtml).toContain('role="radiogroup"');
    expect(plainHtml).toContain('aria-checked="true"');
    expect(plainHtml).toContain("--effort-accent:#9046ff");
  });

  it("explains why there is nothing to choose instead of disappearing", () => {
    expect(render({ model: model([{ id: "off" }]) })).toContain('data-thinking-note="none"');
    expect(render({ model: model(undefined, false) })).toContain('data-thinking-note="none"');
    expect(render({ model: undefined })).toContain('data-thinking-note="unknown"');
    expect(render({ model: model() })).toContain('data-thinking-note="unknown"');
  });

  it("disables the slider when the picker is read-only", () => {
    const html = render({ model: levels, level: "low", disabled: true });
    expect(html).toContain('aria-disabled="true"');
    expect(html.match(/<button[^>]*disabled/g)).toHaveLength(3);
  });

  it("renders the interactive cost spectrum when the model has numeric pricing or is free", () => {
    const paid: AgentModel = {
      id: "claude-opus-5-5-medium",
      name: "Claude Opus 5.5",
      pricing: { tier: "high", input: 4, cacheRead: 0.2, output: 20, sidekickFree: true },
    };
    const free: AgentModel = { id: "swe-2-medium", name: "SWE-2", free: true };
    const paidHtml = render({
      model: paid,
      modelLabel: paid.name,
      scaleModels: [
        free,
        paid,
        { id: "max", name: "Max", pricing: { input: 20, cacheRead: 2, output: 100 } },
      ],
    });
    expect(paidHtml).toContain("data-cost-spectrum");
    expect(paidHtml).toContain('data-cost-dot="selected"');
    expect(paidHtml).toContain('data-cost-metric="input"');
    expect(paidHtml).toContain('data-cost-metric="cacheRead"');
    expect(paidHtml).toContain('data-cost-metric="output"');
    expect(paidHtml).toContain("$4");
    expect(paidHtml).toContain("$0.2");
    expect(paidHtml).toContain("$20");

    const freeHtml = render({ model: free, modelLabel: free.name });
    expect(freeHtml).toContain("data-cost-spectrum");
    expect(freeHtml).toContain('data-free="true"');

    const goModel: AgentModel = {
      id: "opencode-go/flash",
      name: "DeepSeek Flash",
      allowance: { level: "light", requestsPer5h: 3200 },
      pricing: { tier: "low", input: 0.15, output: 0.6 },
    };
    const goHtml = render({ model: goModel, modelLabel: goModel.name });
    expect(goHtml).toContain("data-cost-spectrum");
    expect(goHtml).toContain('data-cost-metric="allowance"');
    expect(goHtml).toContain("~3,200");

    const tierOnly: AgentModel = { id: "tier-only", name: "TierOnly", pricing: { tier: "high" } };
    const tierOnlyHtml = render({ model: tierOnly, modelLabel: tierOnly.name });
    expect(tierOnlyHtml).not.toContain("data-cost-spectrum");
    expect(tierOnlyHtml).toContain("data-model-pricing");

    const plainHtml = render({ model: levels, level: "high" });
    expect(plainHtml).not.toContain("data-cost-spectrum");
    expect(plainHtml).not.toContain("data-model-pricing");
  });

  it("shows the Ultracode switch only when the model is known to support it", () => {
    const capable: AgentModel = {
      id: "m",
      name: "M",
      capabilities: { thinkingLevels: [{ id: "high" }, { id: "xhigh" }], ultracode: true },
    };
    const on = render({ model: capable, ultracode: { value: true, onChange: () => {} } });
    expect(on).toContain("data-ultracode");
    expect(on).toContain('role="switch"');
    expect(on).toContain('aria-checked="true"');
    const off = render({ model: capable, ultracode: { value: false, onChange: () => {} } });
    expect(off).toContain('aria-checked="false"');

    const unsupported = { ...capable, capabilities: { ...capable.capabilities, ultracode: false } };
    const unknown = { ...capable, capabilities: { thinkingLevels: [{ id: "xhigh" }] } };
    for (const candidate of [unsupported, unknown, undefined])
      expect(
        render({ model: candidate, ultracode: { value: false, onChange: () => {} } }),
      ).not.toContain("data-ultracode");
    expect(render({ model: capable })).not.toContain("data-ultracode");
  });

  it("disables the Ultracode switch when the picker is read-only", () => {
    const capable: AgentModel = { id: "m", name: "M", capabilities: { ultracode: true } };
    const html = render({
      model: capable,
      disabled: true,
      ultracode: { value: false, onChange: () => {} },
    });
    expect(html).toMatch(/role="switch"[^>]*disabled|disabled[^>]*role="switch"/);
  });

  it("adds a context size dropdown below the effort slider only when the model offers two or more", () => {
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
    expect(html).toMatch(/role="combobox"[^>]*aria-label="Context size"/);
    // 档位收在下拉里,不在列里铺开
    expect(html).not.toContain('role="radio"');
    const single = { ...sized, capabilities: { contextWindows: [200_000] } };
    expect(render({ model: single, context: { value: null, onPick: () => {} } })).not.toContain(
      "data-context-windows",
    );
  });

  it("renders two speeds as a compact switch (on = the faster tier), three or more as a list", () => {
    const twoTier: AgentModel = {
      id: "grok",
      name: "Grok",
      capabilities: {
        thinkingLevels: [{ id: "low" }],
        speeds: [
          { id: "false", name: "Standard" },
          { id: "true", name: "Fast" },
        ],
      },
    };
    // 打开 = 更快的那档
    const on = render({ model: twoTier, speed: { value: "true", onPick: () => {} } });
    expect(on).toContain("data-speeds-toggle");
    expect(on).not.toContain('data-speeds="true"');
    expect(on).toContain("Fast");
    expect(on).toMatch(
      /role="switch"[^>]*aria-checked="true"|aria-checked="true"[^>]*role="switch"/,
    );
    // 关掉(默认或显式标准档)都是 unchecked
    for (const value of [null, "false"]) {
      const off = render({ model: twoTier, speed: { value, onPick: () => {} } });
      expect(off).toContain("data-speeds-toggle");
      expect(off).toMatch(
        /role="switch"[^>]*aria-checked="false"|aria-checked="false"[^>]*role="switch"/,
      );
    }
    // 三档以上仍是列表(Codex 的 Standard/Fast/Ultrafast),含"默认"行
    const threeTier: AgentModel = {
      ...twoTier,
      capabilities: {
        speeds: [
          { id: "standard", name: "Standard" },
          { id: "fast", name: "Fast" },
          { id: "ultrafast", name: "Ultrafast" },
        ],
      },
    };
    const list = render({ model: threeTier, speed: { value: "fast", onPick: () => {} } });
    expect(list).toContain('data-speeds="true"');
    expect(list).not.toContain("data-speeds-toggle");
    expect(list).toContain("Ultrafast");
    // 只有一档不画任何东西
    const single = { ...twoTier, capabilities: { speeds: [{ id: "false", name: "Standard" }] } };
    const none = render({ model: single, speed: { value: null, onPick: () => {} } });
    expect(none).not.toContain('data-speeds="true"');
    expect(none).not.toContain("data-speeds-toggle");
  });

  it("shows image input / output icons under the model name only for known-yes capabilities", () => {
    const withCaps = (input?: string[], output?: string[]) =>
      ({
        id: "m",
        name: "M",
        capabilities: {
          ...(input === undefined ? {} : { input }),
          ...(output === undefined ? {} : { output }),
        },
      }) as AgentModel;
    const both = render({ model: withCaps(["text", "image"], ["text", "image"]) });
    expect(both).toContain('data-badge="image-input"');
    expect(both).toContain('data-badge="image-output"');
    const inputOnly = render({ model: withCaps(["text", "image"], ["text"]) });
    expect(inputOnly).toContain('data-badge="image-input"');
    expect(inputOnly).not.toContain('data-badge="image-output"');
    for (const candidate of [withCaps(["text"], ["text"]), withCaps(), undefined])
      expect(render({ model: candidate })).not.toContain("data-model-capabilities");
  });
});
