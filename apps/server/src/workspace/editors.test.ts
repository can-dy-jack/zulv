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

  it("runs a Windows .cmd editor through cmd.exe as one escaped line", async () => {
    // VS Code 默认装在 `...\Programs\Microsoft VS Code\bin\code.cmd`:命令和路径都带空格
    const dir = join(tempDir("zulv-editors-"), "Microsoft VS Code", "bin");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "code.cmd"), "@echo off\r\n");
    chmodSync(join(dir, "code.cmd"), 0o755);
    const calls: Array<[string, ReadonlyArray<string>, boolean | undefined, boolean | undefined]> =
      [];
    const editors = createEditors({
      platform: "win32",
      env: { PATH: dir, PATHEXT: ".CMD" },
      spawnDetached: async (command, args, ignoreExitCode, shell) =>
        void calls.push([command, args, ignoreExitCode, shell]),
    });
    await editors.open("vscode", "C:\\Users\\John Smith\\my project");
    const [command, args, , shell] = calls[0]!;
    expect(shell).toBe(true);
    expect(args).toEqual([]);
    expect(command).toBe(
      `${join(dir, "code.cmd").replaceAll(" ", "^ ")} ^"C:\\Users\\John^ Smith\\my^ project^"`,
    );
    await expect(editors.open("vscode", "C:\\100%\\x")).rejects.toThrow(/unsupported/);
  });

  it("opens Windows Terminal in the directory, only on Windows", async () => {
    const bin = fakeBin(["wt.exe"]);
    const calls: Array<[string, ReadonlyArray<string>]> = [];
    const editors = createEditors({
      platform: "win32",
      env: { PATH: bin, PATHEXT: ".EXE" },
      spawnDetached: async (command, args) => void calls.push([command, args]),
    });
    expect((await editors.list()).map((editor) => editor.id)).toEqual([
      "file-manager",
      "windows-terminal",
    ]);
    await editors.open("windows-terminal", "C:\\work");
    expect(calls).toEqual([[join(bin, "wt.exe"), ["-d", "C:\\work"]]]);
    expect(
      await createEditors({ platform: "linux", env: { PATH: fakeBin(["wt"]) } }).list(),
    ).toEqual([]);
  });

  it("names the platform's file manager", () => {
    expect(fileManagerVariant("darwin")).toBe("finder");
    expect(fileManagerVariant("win32")).toBe("explorer");
    expect(fileManagerVariant("linux")).toBe("files");
  });
});
