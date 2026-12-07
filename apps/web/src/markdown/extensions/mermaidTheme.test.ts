import { describe, expect, it } from "vite-plus/test";
import { mermaidConfig } from "./mermaidTheme.ts";
import { BUILTIN_THEMES } from "../../theme/themes.ts";

describe("mermaidConfig", () => {
  it("never loosens the security level and does not auto-run on the page", () => {
    for (const theme of BUILTIN_THEMES) {
      const config = mermaidConfig(theme, "Inter");
      expect(config.securityLevel).toBe("strict");
      expect(config.startOnLoad).toBe(false);
    }
  });

  it("follows the theme: dark flag, text and surface colors, font", () => {
    for (const theme of BUILTIN_THEMES) {
      const variables = mermaidConfig(theme, "Inter, sans-serif").themeVariables ?? {};
      expect(variables["darkMode"]).toBe(theme.colorScheme === "dark");
      expect(variables["primaryTextColor"]).toBe(theme.tokens["text-1"]);
      expect(variables["primaryColor"]).toBe(theme.tokens["bg-raised"]);
      expect(variables["fontFamily"]).toBe("Inter, sans-serif");
    }
  });

  it("only hands mermaid concrete colors, never css variables", () => {
    for (const theme of BUILTIN_THEMES) {
      const values = Object.values(mermaidConfig(theme, "Inter").themeVariables ?? {});
      for (const value of values) expect(String(value)).not.toContain("var(");
    }
  });
});
