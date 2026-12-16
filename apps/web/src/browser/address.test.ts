import { describe, expect, it } from "vite-plus/test";
import { displayAddress, normalizeAddress } from "./address.ts";

const SEARCH = "https://search.test/?q=";
const normalize = (input: string) => normalizeAddress(input, SEARCH);

describe("normalizeAddress", () => {
  it("keeps full http(s) addresses", () => {
    expect(normalize("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(normalize("  http://localhost:3000  ")).toBe("http://localhost:3000/");
  });

  it("adds http:// for local and private addresses", () => {
    expect(normalize("localhost:3000")).toBe("http://localhost:3000/");
    expect(normalize("localhost")).toBe("http://localhost/");
    expect(normalize("127.0.0.1:8080/api")).toBe("http://127.0.0.1:8080/api");
    expect(normalize("[::1]:5173")).toBe("http://[::1]:5173/");
    expect(normalize("192.168.1.10")).toBe("http://192.168.1.10/");
    expect(normalize("app.localhost:5173")).toBe("http://app.localhost:5173/");
  });

  it("adds https:// for things that look like domains", () => {
    expect(normalize("example.com")).toBe("https://example.com/");
    expect(normalize("docs.example.com/guide#x")).toBe("https://docs.example.com/guide#x");
    expect(normalize("myhost:8443")).toBe("https://myhost:8443/");
  });

  it("searches for everything else", () => {
    expect(normalize("react hooks")).toBe(`${SEARCH}react%20hooks`);
    expect(normalize("vite")).toBe(`${SEARCH}vite`);
    expect(normalize("javascript:alert(1)")).toBe(`${SEARCH}javascript%3Aalert(1)`);
    expect(normalize("file:///etc/passwd")).toBe(`${SEARCH}file%3A%2F%2F%2Fetc%2Fpasswd`);
    expect(normalize(".hidden")).toBe(`${SEARCH}.hidden`);
  });

  it("returns null for empty input and keeps about:blank", () => {
    expect(normalize("   ")).toBeNull();
    expect(normalize("about:blank")).toBe("about:blank");
  });
});

describe("displayAddress", () => {
  it("drops the bare trailing slash and hides about:blank", () => {
    expect(displayAddress("http://localhost:5173/")).toBe("http://localhost:5173");
    expect(displayAddress("http://localhost:5173/a/")).toBe("http://localhost:5173/a/");
    expect(displayAddress("about:blank")).toBe("");
  });
});
