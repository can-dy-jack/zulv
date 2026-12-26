import { describe, expect, it } from "vite-plus/test";
import { reportFailure } from "./reportFailure.ts";
import { toastStore } from "./toastStore.ts";

describe("reportFailure", () => {
  it("shows one error per action and closes it once the action succeeds", async () => {
    reportFailure(Promise.reject(new Error("first")), "pin:t1", "Couldn’t pin");
    reportFailure(Promise.reject(new Error("second")), "pin:t1", "Couldn’t pin");
    await Promise.resolve();
    await Promise.resolve();
    expect(toastStore.getState()).toMatchObject([
      { id: "pin:t1", tone: "error", title: "Couldn’t pin", description: "second", open: true },
    ]);

    reportFailure(Promise.resolve(), "pin:t1", "Couldn’t pin");
    await Promise.resolve();
    await Promise.resolve();
    expect(toastStore.getState()).toMatchObject([{ id: "pin:t1", open: false }]);
  });
});
