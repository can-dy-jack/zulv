import { describe, expect, it } from "vite-plus/test";
import { allowedOriginsFor, isAllowedOrigin } from "./origin.ts";

describe("isAllowedOrigin", () => {
  const allowed = allowedOriginsFor([3002]);

  it("accepts the server's own origins", () => {
    expect(isAllowedOrigin("http://localhost:3002", allowed)).toBe(true);
    expect(isAllowedOrigin("http://127.0.0.1:3002", allowed)).toBe(true);
  });

  it("rejects a missing origin", () => {
    expect(isAllowedOrigin(undefined, allowed)).toBe(false);
  });

  it("rejects other sites, ports and schemes", () => {
    expect(isAllowedOrigin("https://evil.example", allowed)).toBe(false);
    expect(isAllowedOrigin("http://evil.example:3002", allowed)).toBe(false);
    expect(isAllowedOrigin("http://localhost:5173", allowed)).toBe(false);
    expect(isAllowedOrigin("https://localhost:3002", allowed)).toBe(false);
    expect(isAllowedOrigin("null", allowed)).toBe(false);
  });

  it("accepts every listed port", () => {
    const withDev = allowedOriginsFor([3002, 5173]);
    expect(isAllowedOrigin("http://localhost:5173", withDev)).toBe(true);
    expect(isAllowedOrigin("http://127.0.0.1:5173", withDev)).toBe(true);
    expect(isAllowedOrigin("http://localhost:3002", withDev)).toBe(true);
    expect(isAllowedOrigin("http://localhost:5174", withDev)).toBe(false);
  });
});
