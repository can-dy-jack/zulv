import { describe, expect, it } from "vite-plus/test";
import {
  faviconUrlForHost,
  isPublicFaviconHost,
  leadingExternalLinkTextLength,
  publicHostForLink,
} from "./linkFavicon.ts";

describe("isPublicFaviconHost", () => {
  it("allows public domains and public IPs", () => {
    expect(isPublicFaviconHost("github.com")).toBe(true);
    expect(isPublicFaviconHost("docs.vite.dev.")).toBe(true);
    expect(isPublicFaviconHost("1.1.1.1")).toBe(true);
    expect(isPublicFaviconHost("2606:4700:4700::1111")).toBe(true);
  });

  it("blocks localhost, private networks, internal labels, and private TLDs", () => {
    for (const host of [
      "localhost",
      "app.localhost",
      "nas.local",
      "dev.ts.net",
      "home.arpa",
      "intranet",
      "wiki.corp.company.com",
      "api.internal.company.com",
      "portal.intranet",
      "demo.example",
      "staging.test",
      "127.0.0.1",
      "10.0.0.1",
      "172.16.0.5",
      "192.168.1.1",
      "100.64.0.1",
      "::1",
      "fe80::1",
      "fc00::1",
      "2001:db8::1",
      "github.com..",
    ]) {
      expect(isPublicFaviconHost(host), host).toBe(false);
    }
  });
});

describe("publicHostForLink & faviconUrlForHost", () => {
  it("extracts normalized public host and builds Google favicon URL", () => {
    expect(publicHostForLink("https://GitHub.com/org/repo")).toBe("github.com");
    expect(faviconUrlForHost("github.com")).toBe(
      "https://www.google.com/s2/favicons?domain=github.com&sz=32",
    );
  });

  it("returns null for non-http(s) or private links", () => {
    expect(publicHostForLink("mailto:a@b.com")).toBeNull();
    expect(publicHostForLink("http://localhost:3000/foo")).toBeNull();
    expect(publicHostForLink("https://wiki.internal.acme.com/doc")).toBeNull();
    expect(publicHostForLink("#section")).toBeNull();
    expect(publicHostForLink(undefined)).toBeNull();
  });
});

describe("leadingExternalLinkTextLength", () => {
  it("keeps protocol or first full code point together with the icon", () => {
    expect(leadingExternalLinkTextLength("https://example.com")).toBe(8);
    expect(leadingExternalLinkTextLength("http://example.com")).toBe(7);
    expect(leadingExternalLinkTextLength("文档")).toBe(1);
    expect(leadingExternalLinkTextLength("🚀 launch")).toBe(2);
    expect(leadingExternalLinkTextLength("")).toBe(0);
  });
});
