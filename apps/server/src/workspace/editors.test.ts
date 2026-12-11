import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { createEditors, fileManagerVariant, UnavailableEditorError } from "./editors.ts";

function fakeBin(names: ReadonlyArray<string>): string {
  const dir = join(tempDir("zulv-editors-"), "bin");
  mkdirSync(dir, { recursive: true });
  for (const name of names) {
    const path = join(dir, name);
    writeFileSync(path, "#!/bin/sh\nexit 0\n");
    chmodSync(path, 0o755);
  }
  return dir;
}

describe("editors", () => {
  it("lists the editors found on PATH in table order", async () => {
    const bin = fakeBin(["cursor", "code"]);
    const editors = createEditors({ platform: "linux", env: { PATH: bin } });
    expect(await editors.list()).toEqual([
      { id: "vscode", label: "VS Code", kind: "editor", icon: null },
      { id: "cursor", label: "Cursor", kind: "editor", icon: null },
    ]);
  });

  it("offers the file manager on Linux only with a display and xdg-open", async () => {
    const bin = fakeBin(["xdg-open"]);
    expect(await createEditors({ platform: "linux", env: { PATH: bin } }).list()).toEqual([]);
    const withDisplay = await createEditors({
      platform: "linux",
      env: { PATH: bin, DISPLAY: ":0" },
    }).list();
    expect(withDisplay).toEqual([
      { id: "file-manager", label: "", kind: "file-manager", icon: null, fileManager: "files" },
    ]);
  });

  it("opens the path with the editor's own command, as one argument", async () => {
    const bin = fakeBin(["code"]);
    const calls: Array<[string, ReadonlyArray<string>]> = [];
    const editors = createEditors({
      platform: "linux",
      env: { PATH: bin, DISPLAY: ":0" },
      spawnDetached: async (command, args) => void calls.push([command, args]),
    });
    await editors.open("vscode", "/work/my project; rm -rf ~");
    expect(calls).toEqual([[join(bin, "code"), ["/work/my project; rm -rf ~"]]]);
  });

  it("refuses editors that are not installed or not in the table", async () => {
    const editors = createEditors({ platform: "linux", env: { PATH: fakeBin([]) } });
    await expect(editors.open("vscode", "/tmp")).rejects.toBeInstanceOf(UnavailableEditorError);
    await expect(editors.open("rm", "/tmp")).rejects.toBeInstanceOf(UnavailableEditorError);
  });

  it("names the platform's file manager", () => {
    expect(fileManagerVariant("darwin")).toBe("finder");
    expect(fileManagerVariant("win32")).toBe("explorer");
    expect(fileManagerVariant("linux")).toBe("files");
  });
});
