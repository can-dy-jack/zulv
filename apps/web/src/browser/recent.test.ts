import { describe, expect, it } from "vite-plus/test";
import { addRecent, parseRecent } from "./recent.ts";

describe("recent pages", () => {
  it("moves a revisited page to the front and keeps its old title when the new one is empty", () => {
    let list = addRecent([], { url: "http://localhost:3000/", title: "App", at: 1 });
    list = addRecent(list, { url: "https://example.com/", title: "Example", at: 2 });
    list = addRecent(list, { url: "http://localhost:3000/", title: "", at: 3 });
    expect(list).toEqual([
      { url: "http://localhost:3000/", title: "App", at: 3 },
      { url: "https://example.com/", title: "Example", at: 2 },
    ]);
  });

  it("keeps at most the limit and ignores non-web addresses", () => {
    let list = addRecent([], { url: "about:blank", title: "", at: 1 });
    expect(list).toEqual([]);
    for (let i = 0; i < 5; i += 1)
      list = addRecent(list, { url: `http://localhost:${3000 + i}/`, title: "", at: i }, 3);
    expect(list.map((item) => item.url)).toEqual([
      "http://localhost:3004/",
      "http://localhost:3003/",
      "http://localhost:3002/",
    ]);
  });

  it("drops malformed stored entries", () => {
    expect(
      parseRecent([
        { url: "https://ok.test/", title: "ok", at: 1 },
        { url: "file:///x", title: "", at: 1 },
        { url: "https://no-title.test/" },
        "junk",
      ]),
    ).toEqual([{ url: "https://ok.test/", title: "ok", at: 1 }]);
    expect(parseRecent("nope")).toEqual([]);
  });
});
