import type { EditorInfo } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { pickEditor } from "./openIn.ts";

const editor = (id: string, kind: EditorInfo["kind"] = "editor"): EditorInfo => ({
  id,
  label: id,
  kind,
  icon: null,
});

describe("pickEditor", () => {
  const list = [editor("file-manager", "file-manager"), editor("vscode"), editor("cursor")];
  it("keeps the last one used while it is still installed", () => {
    expect(pickEditor(list, "cursor")?.id).toBe("cursor");
    expect(pickEditor(list, "file-manager")?.id).toBe("file-manager");
  });
  it("falls back to the file manager, then to the first app", () => {
    expect(pickEditor(list, "zed")?.id).toBe("file-manager");
    expect(pickEditor(list, null)?.id).toBe("file-manager");
    expect(pickEditor([editor("vscode"), editor("terminal", "terminal")], null)?.id).toBe("vscode");
    expect(pickEditor([], null)).toBeUndefined();
  });
});
