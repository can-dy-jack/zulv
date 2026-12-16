import { describe, expect, it } from "vite-plus/test";
import { agentUrlAllowed, previewable } from "./browser.ts";

describe("agentUrlAllowed", () => {
  it("limits the local policy to loopback and private addresses", () => {
    expect(agentUrlAllowed("http://localhost:5173/", "local")).toBe(true);
    expect(agentUrlAllowed("http://192.168.1.4:3000/", "local")).toBe(true);
    expect(agentUrlAllowed("https://github.com/", "local")).toBe(false);
    expect(agentUrlAllowed("about:blank", "local")).toBe(true);
  });

  it("allows any web address with the any policy, nothing when off, never other schemes", () => {
    expect(agentUrlAllowed("https://github.com/", "any")).toBe(true);
    expect(agentUrlAllowed("http://localhost:5173/", "off")).toBe(false);
    expect(agentUrlAllowed("file:///etc/passwd", "any")).toBe(false);
    expect(agentUrlAllowed("javascript:alert(1)", "any")).toBe(false);
    expect(agentUrlAllowed("nonsense", "any")).toBe(false);
  });
});

describe("previewable", () => {
  it("only allows loopback http(s) addresses", () => {
    expect(previewable("http://localhost:5173/")).toBe(true);
    expect(previewable("http://127.0.0.1:8000/x")).toBe(true);
    expect(previewable("http://[::1]:3000/")).toBe(true);
    expect(previewable("http://app.localhost:5173/")).toBe(true);
    expect(previewable("http://0.0.0.0:4000/")).toBe(true);
    expect(previewable("http://192.168.1.5:3000/")).toBe(false);
    expect(previewable("https://example.com/")).toBe(false);
    expect(previewable("file:///etc/passwd")).toBe(false);
  });
});
