import { describe, expect, it } from "vite-plus/test";
import { annotationText, dataUrlToFile, padRect } from "./annotation.ts";
import { cancelPickerScript, pickerScript } from "./picker.ts";

const labels = { page: "Page", element: "Element", region: "Region", note: "Note" };

describe("annotationText", () => {
  it("describes an element with its selector, text and HTML", () => {
    const text = annotationText(
      {
        kind: "element",
        url: "http://localhost:5173/",
        title: "App",
        rect: { x: 0, y: 0, width: 10, height: 10 },
        selector: "main > h1.title",
        tag: "h1",
        text: "Welcome",
        html: '<h1 class="title">Welcome</h1>',
      },
      "  make it bigger ",
      labels,
    );
    expect(text).toBe(
      [
        "Page: http://localhost:5173/",
        'Element: `main > h1.title` (<h1> "Welcome")',
        '```html\n<h1 class="title">Welcome</h1>\n```',
        "Note: make it bigger",
      ].join("\n"),
    );
  });

  it("uses a longer fence when the HTML contains backticks, and describes regions", () => {
    const element = annotationText(
      {
        kind: "element",
        url: "http://x/",
        title: "",
        rect: { x: 0, y: 0, width: 1, height: 1 },
        selector: "pre",
        tag: "pre",
        text: "",
        html: "<pre>```js</pre>",
      },
      "",
      labels,
    );
    expect(element).toContain("````html\n<pre>```js</pre>\n````");
    expect(element).not.toContain("Note");
    expect(
      annotationText(
        {
          kind: "region",
          url: "http://x/",
          title: "",
          rect: { x: 10.4, y: 20, width: 100, height: 50.6 },
        },
        "here",
        labels,
      ),
    ).toBe("Page: http://x/\nRegion: 100 × 51 @ (10, 20)\nNote: here");
  });
});

describe("padRect", () => {
  it("pads and clamps to the viewport", () => {
    expect(
      padRect({ x: 2, y: 50, width: 100, height: 20 }, 8, { width: 105, height: 800 }),
    ).toEqual({
      x: 0,
      y: 42,
      width: 105,
      height: 36,
    });
  });
});

describe("dataUrlToFile", () => {
  it("decodes base64 data URLs", async () => {
    const file = dataUrlToFile("data:image/png;base64,aGVsbG8=", "shot.png");
    expect(file.type).toBe("image/png");
    expect(file.name).toBe("shot.png");
    expect(await file.text()).toBe("hello");
  });
});

describe("picker scripts", () => {
  it("are standalone scripts", () => {
    // oxlint-disable-next-line no-implied-eval
    expect(() => new Function(pickerScript("element", "#3366ff", "Esc"))).not.toThrow();
    // oxlint-disable-next-line no-implied-eval
    expect(() => new Function(cancelPickerScript)).not.toThrow();
  });
});
