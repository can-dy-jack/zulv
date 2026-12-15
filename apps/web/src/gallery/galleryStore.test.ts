import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  closeGallery,
  currentGallery,
  goToImage,
  openGallery,
  pickGallery,
} from "./galleryStore.ts";

const item = (src: string) => ({ src, alt: src });

describe("pickGallery", () => {
  it("keeps document order and points at the clicked image", () => {
    const picked = pickGallery([item("a"), item("b"), item("c")], 1);
    expect(picked?.items.map((entry) => entry.src)).toEqual(["a", "b", "c"]);
    expect(picked?.index).toBe(1);
  });

  it("drops images without an address and shifts the index accordingly", () => {
    const picked = pickGallery([item(""), item("b"), item(""), item("d")], 3);
    expect(picked?.items.map((entry) => entry.src)).toEqual(["b", "d"]);
    expect(picked?.index).toBe(1);
  });

  it("gives up when the clicked image itself has no address or is not in the list", () => {
    expect(pickGallery([item("")], 0)).toBeNull();
    expect(pickGallery([item("a")], -1)).toBeNull();
  });
});

describe("gallery state", () => {
  afterEach(closeGallery);

  it("opens, moves and closes", () => {
    openGallery({ items: [item("a"), item("b")], index: 0 });
    goToImage(1);
    expect(currentGallery()?.index).toBe(1);
    closeGallery();
    expect(currentGallery()).toBeNull();
  });

  it("ignores out-of-range indexes", () => {
    openGallery({ items: [item("a"), item("b")], index: 0 });
    goToImage(5);
    goToImage(-1);
    expect(currentGallery()?.index).toBe(0);
  });
});
