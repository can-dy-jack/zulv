import { describe, expect, it } from "vite-plus/test";
import { ART } from "./art.tsx";
import {
  particleCount,
  resizeParticles,
  spawnParticle,
  stepParticles,
  particleSwatch,
  TUMBLES,
  windAt,
  type Particle,
} from "./particles.ts";
import { decorOf, parseDecor } from "./controller.ts";
import { DECOR_PRESETS, NO_DECOR } from "./presets.ts";
import { DECOR_SLOTS, type ParticleDecor } from "./types.ts";

const decor: ParticleDecor = {
  shape: "flake",
  color: { light: "#456", dark: "#fff" },
  count: 100,
  size: [1, 3],
  speed: [20, 60],
  sway: 10,
  wind: 30,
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
      expect(p.alpha).toBeGreaterThan(0);
      expect(p.alpha).toBeLessThanOrEqual(0.9);
      expect(p.y).toBeLessThan(0);
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(800);
    }
    expect(spawnParticle(decor, 800, 600, random, true).y).toBeGreaterThanOrEqual(0);
  });

  it("falls, and recycles a particle that leaves the bottom", () => {
    const random = seeded();
    const particle: Particle = {
      x: 5,
      y: 590,
      r: 2,
      vy: 100,
      phase: 0,
      omega: 1,
      drift: 1,
      rot: 0,
      spin: 0,
      flip: 0,
      flipSpeed: 0,
      alpha: 1,
      kind: "soft",
      variant: 0,
    };
    const particles = [particle];
    stepParticles(particles, decor, 800, 600, 0.05, random, 0);
    expect(particles[0]).toBe(particle);
    expect(particle.y).toBeGreaterThan(590);
    stepParticles(particles, decor, 800, 600, 0.5, random, 0);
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
    expect(particles.every((p) => p.x <= 960)).toBe(true);
  });

  it("layers flakes by depth: far dots, mid crystals, near bokeh", () => {
    const random = seeded();
    const kinds = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const p = spawnParticle(decor, 800, 600, random, true);
      kinds.add(p.kind);
      if (p.kind !== "crystal") expect(p.spin).toBe(0);
    }
    expect([...kinds].toSorted()).toEqual(["bokeh", "crystal", "soft"]);
    const dots = Array.from({ length: 50 }, () =>
      spawnParticle({ ...decor, shape: "dot" }, 800, 600, random, true),
    );
    expect(dots.every((p) => p.kind === "soft")).toBe(true);
  });

  it("tumbles confetti, coins, petals and bamboo leaves with a flip, and gives each shape its own kind", () => {
    const random = seeded();
    for (const shape of ["confetti", "coin", "petal", "bamboo-leaf"] as const) {
      const particles = Array.from({ length: 30 }, () =>
        spawnParticle({ ...decor, shape }, 800, 600, random, true),
      );
      expect(particles.every((p) => p.kind === shape && TUMBLES.has(p.kind))).toBe(true);
      expect(particles.every((p) => p.flipSpeed > 0)).toBe(true);
      const p = particles[0]!;
      const before = p.flip;
      stepParticles([p], decor, 800, 600, 0.1, random, 0);
      expect(p.flip).toBeGreaterThan(before);
    }
    expect(spawnParticle(decor, 800, 600, random, true).flipSpeed).toBe(0);
  });

  it("picks a swatch: configured color for scheme-aware shapes, fixed colors for the rest", () => {
    expect(particleSwatch(decor, "dark")).toBe("#fff");
    expect(particleSwatch({ ...decor, shape: "bamboo-leaf" }, "light")).toBe("#456");
    expect(particleSwatch({ ...decor, shape: "bamboo-leaf" }, "dark")).toBe("#fff");
    expect(particleSwatch({ ...decor, shape: "coin" }, "dark")).toMatch(/^#/);
    expect(particleSwatch({ ...decor, shape: "coin" }, "dark")).toBe(
      particleSwatch({ ...decor, shape: "coin" }, "light"),
    );
  });

  it("blows with a gust that changes strength and direction, and wraps horizontally", () => {
    const winds = Array.from({ length: 200 }, (_, i) => windAt(decor, i * 0.5));
    expect(Math.max(...winds)).toBeGreaterThan(10);
    expect(Math.min(...winds)).toBeLessThan(-10);
    expect(windAt({ ...decor, wind: 0 }, 3)).toBe(0);

    const particle = spawnParticle(decor, 800, 600, seeded(), true);
    Object.assign(particle, { x: 839, y: 100, phase: Math.PI / 2, omega: 0, drift: 1, vy: 0 });
    stepParticles([particle], { ...decor, wind: 600 }, 800, 600, 0.05, seeded(), 3);
    expect(particle.x).toBeLessThan(800);
  });
});

describe("decor presets", () => {
  it("only references registered art and known slots", () => {
    for (const preset of DECOR_PRESETS)
      for (const item of preset.decor.ornaments ?? []) {
        expect(ART[item.art], `${preset.id}:${item.art}`).toBeDefined();
        expect(DECOR_SLOTS).toContain(item.slot);
      }
  });

  it("has unique ids and never collides with the no-decor id", () => {
    const ids = DECOR_PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain(NO_DECOR);
  });

  it("gives dot, flake and bamboo-leaf particles a color for both color schemes", () => {
    for (const preset of DECOR_PRESETS) {
      const particles = preset.decor.particles;
      if (
        particles?.shape !== "dot" &&
        particles?.shape !== "flake" &&
        particles?.shape !== "bamboo-leaf"
      )
        continue;
      expect([particles.color?.light, particles.color?.dark].every(Boolean)).toBe(true);
    }
  });

  it("keeps the new-year sets on fixed colors: no theme tokens in their art", async () => {
    const source = await import("node:fs/promises").then((fs) =>
      fs.readFile(new URL("./artNewYear.tsx", import.meta.url), "utf8"),
    );
    expect(source).not.toMatch(/var\(--/);
  });

  it("marks the zodiac set as limited to its year", () => {
    const limited = DECOR_PRESETS.filter((preset) => preset.limited !== undefined);
    expect(limited.map((preset) => [preset.id, preset.limited?.year])).toEqual([
      ["zodiac-2027", 2027],
    ]);
  });

  it("gives ink-wash and new-year sets their own corner/vertical compositions instead of Christmas slots", () => {
    for (const preset of DECOR_PRESETS) {
      if (preset.id === "christmas") continue;
      const slots = (preset.decor.ornaments ?? []).map((item) => item.slot);
      expect(slots, preset.id).not.toContain("window-top");
      expect(slots, preset.id).not.toContain("sidebar-header");
      expect(slots, preset.id).toContain("window-bottom-right");
    }
  });

  it("parses stored selections and falls back to none", () => {
    const [first] = DECOR_PRESETS;
    expect(parseDecor({ id: first!.id })).toBe(first!.id);
    expect(parseDecor(first!.id)).toBe(first!.id);
    for (const bad of [null, undefined, 3, "gone", { id: "gone" }, {}])
      expect(parseDecor(bad)).toBe(NO_DECOR);
    expect(decorOf(NO_DECOR)).toBeUndefined();
    expect(decorOf(first!.id)).toBe(first!.decor);
  });
});
