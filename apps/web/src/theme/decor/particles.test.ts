import { describe, expect, it } from "vite-plus/test";
import { deriveTheme } from "../derive.ts";
import { BUILTIN_THEMES, zulvDark } from "../themes.ts";
import { ART } from "./art.tsx";
import {
  particleCount,
  resizeParticles,
  spawnParticle,
  stepParticles,
  type Particle,
} from "./particles.ts";
import { DECOR_SLOTS, type ParticleDecor } from "./types.ts";

const decor: ParticleDecor = {
  shape: "flake",
  color: "#fff",
  count: 100,
  size: [1, 3],
  speed: [20, 60],
  sway: 10,
  opacity: [0.3, 0.9],
};

const seeded = (): (() => number) => {
  let state = 42;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
};

describe("particles", () => {
  it("scales the count with the viewport area and keeps a floor", () => {
    expect(particleCount(decor, 1920, 1080)).toBe(100);
    expect(particleCount(decor, 3840, 2160)).toBe(100);
    expect(particleCount(decor, 960, 540)).toBe(30);
    expect(particleCount(decor, 100, 100)).toBe(30);
  });

  it("spawns inside the configured ranges, above the viewport unless initial", () => {
    const random = seeded();
    for (let i = 0; i < 200; i++) {
      const p = spawnParticle(decor, 800, 600, random, false);
      expect(p.r).toBeGreaterThanOrEqual(1);
      expect(p.r).toBeLessThanOrEqual(3);
      expect(p.alpha).toBeGreaterThanOrEqual(0.3);
      expect(p.alpha).toBeLessThanOrEqual(0.9);
      expect(p.y).toBeLessThan(0);
      expect(p.baseX).toBeGreaterThanOrEqual(0);
      expect(p.baseX).toBeLessThanOrEqual(800);
    }
    expect(spawnParticle(decor, 800, 600, random, true).y).toBeGreaterThanOrEqual(0);
  });

  it("falls, and recycles a particle that leaves the bottom", () => {
    const random = seeded();
    const particle: Particle = { baseX: 5, y: 590, r: 2, vy: 100, phase: 0, omega: 1, alpha: 1 };
    const particles = [particle];
    stepParticles(particles, decor, 800, 600, 0.05, random);
    expect(particles[0]).toBe(particle);
    expect(particle.y).toBeCloseTo(595);
    stepParticles(particles, decor, 800, 600, 0.5, random);
    expect(particles[0]).not.toBe(particle);
    expect(particles[0]!.y).toBeLessThan(0);
  });

  it("resizes the pool to the target count", () => {
    const random = seeded();
    const particles: Particle[] = [];
    resizeParticles(particles, decor, 1920, 1080, random);
    expect(particles).toHaveLength(100);
    resizeParticles(particles, decor, 960, 540, random);
    expect(particles).toHaveLength(30);
    expect(particles.every((p) => p.baseX <= 960)).toBe(true);
  });
});

describe("theme decor", () => {
  it("only references registered art and known slots", () => {
    for (const theme of BUILTIN_THEMES)
      for (const item of theme.decor?.ornaments ?? []) {
        expect(ART[item.art], `${theme.id}:${item.art}`).toBeDefined();
        expect(DECOR_SLOTS).toContain(item.slot);
      }
  });

  it("is inherited by derived themes unless overridden", () => {
    const withDecor = BUILTIN_THEMES.find((theme) => theme.decor !== undefined)!;
    const input = { id: "child", name: "Child", colorScheme: "dark", tokens: {} } as const;
    expect(deriveTheme(withDecor, input).decor).toBe(withDecor.decor);
    expect(deriveTheme(zulvDark, input).decor).toBeUndefined();
    expect(deriveTheme(withDecor, { ...input, decor: {} }).decor).toEqual({});
  });
});
