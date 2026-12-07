import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { LANGUAGE_ICONS } from "../icons/languageIcons.ts";
import { CodeIconsPage } from "./CodeIconsPage.tsx";

describe("CodeIconsPage", () => {
  const html = renderToStaticMarkup(<CodeIconsPage />);

  it("lists every supported language", () => {
    expect(html.match(/data-icon="/g)).toHaveLength(LANGUAGE_ICONS.length);
    for (const language of LANGUAGE_ICONS) expect(html).toContain(`data-icon="${language.key}"`);
  });

  it("shows the icon of every language, plus every alias", () => {
    expect(html.match(/data-language="/g)).toHaveLength(LANGUAGE_ICONS.length);
    for (const language of LANGUAGE_ICONS) {
      expect(html).toContain(`data-language="${language.key}"`);
      // 别名一个个独立成块,不拼接成一行(拼接 + 省略号会把长的截掉)
      for (const name of language.names)
        expect(html, `${language.key}:${name}`).toContain(`>${name}<`);
    }
  });
});
