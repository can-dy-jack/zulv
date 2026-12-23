import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import "../i18n/index.ts";
import { OPEN_SOURCE_DEPENDENCIES, REFERENCED_PROJECTS } from "./openSource.ts";
import { OpenSourcePage } from "./OpenSourcePage.tsx";

describe("OpenSourcePage", () => {
  it("renders both referenced projects and direct dependencies with safe external links", () => {
    const html = renderToStaticMarkup(<OpenSourcePage />);
    for (const project of REFERENCED_PROJECTS) {
      expect(html).toContain(`data-referenced-project="${project.id}"`);
      expect(html).toContain(project.repo);
    }
    for (const dep of OPEN_SOURCE_DEPENDENCIES) {
      expect(html).toContain(`data-dependency="${dep.name}"`);
      for (const pkg of dep.packages) {
        expect(html).toContain(pkg);
      }
    }
    expect(html).toContain('rel="noopener noreferrer"');
  });
});
