import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { KIRO_SPECS_DIR, listKiroSpecFiles } from "./specFiles.ts";

let cwd: string;

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "zulv-spec-files-test-"));
});

afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

describe("listKiroSpecFiles", () => {
  it("returns empty array when .kiro/specs does not exist", async () => {
    expect(await listKiroSpecFiles(cwd)).toEqual([]);
  });

  it("returns empty array when .kiro exists but specs does not", async () => {
    await mkdir(join(cwd, ".kiro"), { recursive: true });
    expect(await listKiroSpecFiles(cwd)).toEqual([]);
  });

  it("lists files under .kiro/specs/<name>/", async () => {
    const specDir = join(cwd, KIRO_SPECS_DIR, "my-spec");
    await mkdir(specDir, { recursive: true });
    await writeFile(join(specDir, "requirements.md"), "# Requirements");
    await writeFile(join(specDir, "design.md"), "# Design");
    await writeFile(join(specDir, "tasks.md"), "- [ ] 1. Task");
    const files = await listKiroSpecFiles(cwd);
    expect(files).toEqual([
      ".kiro/specs/my-spec/design.md",
      ".kiro/specs/my-spec/requirements.md",
      ".kiro/specs/my-spec/tasks.md",
    ]);
  });

  it("lists multiple spec directories", async () => {
    for (const name of ["spec-a", "spec-b"]) {
      const dir = join(cwd, KIRO_SPECS_DIR, name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "tasks.md"), "- [ ] 1. Task");
    }
    const files = await listKiroSpecFiles(cwd);
    expect(files).toEqual([".kiro/specs/spec-a/tasks.md", ".kiro/specs/spec-b/tasks.md"]);
  });

  it("skips non-directory entries in specs root", async () => {
    const specsRoot = join(cwd, KIRO_SPECS_DIR);
    await mkdir(specsRoot, { recursive: true });
    await writeFile(join(specsRoot, "not-a-dir.txt"), "hello");
    const specDir = join(specsRoot, "real-spec");
    await mkdir(specDir, { recursive: true });
    await writeFile(join(specDir, "tasks.md"), "- [ ] 1. Task");
    const files = await listKiroSpecFiles(cwd);
    expect(files).toEqual([".kiro/specs/real-spec/tasks.md"]);
  });

  it("skips non-file entries inside spec directories", async () => {
    const specDir = join(cwd, KIRO_SPECS_DIR, "my-spec");
    await mkdir(join(specDir, "subdir"), { recursive: true });
    await writeFile(join(specDir, "tasks.md"), "- [ ] 1. Task");
    const files = await listKiroSpecFiles(cwd);
    expect(files).toEqual([".kiro/specs/my-spec/tasks.md"]);
  });

  it("includes any file type, not just .md", async () => {
    const specDir = join(cwd, KIRO_SPECS_DIR, "my-spec");
    await mkdir(specDir, { recursive: true });
    await writeFile(join(specDir, "tasks.md"), "- [ ] 1. Task");
    await writeFile(join(specDir, "notes.txt"), "extra notes");
    const files = await listKiroSpecFiles(cwd);
    expect(files).toContain(".kiro/specs/my-spec/notes.txt");
    expect(files).toContain(".kiro/specs/my-spec/tasks.md");
  });
});
