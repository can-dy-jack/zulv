import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("./attachments.ts", () => ({ attachmentDataUrl: () => Promise.resolve("data:x") }));

const data = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => data.get(key) ?? null,
  setItem: (key: string, value: string) => void data.set(key, value),
});

const attachment = { id: "a1", name: "shot.png", mimeType: "image/png", size: 3 };
/** 重新导入一遍,相当于刷新页面:内存里的清掉,localStorage 还在。 */
const reload = async () => {
  vi.resetModules();
  return await import("./composerFiles.ts");
};

describe("composerFiles", () => {
  beforeEach(() => data.clear());

  it("restores uploaded attachments after a reload, with image previews", async () => {
    (await reload()).seedFiles("thread:a", [attachment]);
    const store = await reload();
    expect(store.readFiles("thread:a").map((file) => file.attachment)).toEqual([attachment]);
    await vi.waitFor(() => expect(store.readFiles("thread:a")[0]?.preview).toBe("data:x"));
    expect(store.readFiles("thread:b")).toEqual([]);
  });

  it("records an upload that finishes after the composer is gone", async () => {
    const store = await reload();
    store.updateFiles("thread:a", () => [
      { key: "k", name: "shot.png", image: true, size: 3, preview: null, status: "uploading" },
    ]);
    store.patchFile("thread:a", "k", { status: "ready", attachment });
    expect((await reload()).readFiles("thread:a")).toHaveLength(1);
  });

  it("forgets a cleared slot", async () => {
    const store = await reload();
    store.seedFiles("thread:a", [attachment]);
    store.updateFiles("thread:a", () => []);
    expect((await reload()).readFiles("thread:a")).toEqual([]);
  });
});
