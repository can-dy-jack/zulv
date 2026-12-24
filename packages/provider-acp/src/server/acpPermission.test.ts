import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  autoPermissionOption,
  isWithin,
  nativeModeId,
  permissionPaths,
  runtimeModeOfNative,
  type PermissionRequestInfo,
} from "./acpPermission.ts";

const options = [
  { optionId: "always", kind: "allow_always" },
  { optionId: "once", kind: "allow_once" },
  { optionId: "no", kind: "reject_once" },
];
const request = (patch: Partial<PermissionRequestInfo>): PermissionRequestInfo => ({
  kind: "edit",
  paths: ["a.txt"],
  options,
  ...patch,
});

describe("nativeModeId", () => {
  it("只认含义明确的模式 id", () => {
    expect(nativeModeId("approval-required", ["default", "acceptEdits", "plan"])).toBe("default");
    expect(nativeModeId("auto-accept-edits", ["default", "acceptEdits"])).toBe("acceptEdits");
    expect(nativeModeId("full-access", ["default", "bypassPermissions"])).toBe("bypassPermissions");
    expect(nativeModeId("full-access", ["read-only", "auto", "full-access"])).toBe("full-access");
    // Mistral Vibe 3.1.4+ 的审批策略模式
    expect(
      nativeModeId("approval-required", ["ask", "accept-edits", "smart-approve", "auto-approve"]),
    ).toBe("ask");
    expect(
      nativeModeId("auto-accept-edits", ["ask", "accept-edits", "smart-approve", "auto-approve"]),
    ).toBe("accept-edits");
    expect(
      nativeModeId("smart-approve", ["ask", "accept-edits", "smart-approve", "auto-approve"]),
    ).toBe("smart-approve");
    expect(
      nativeModeId("full-access", ["ask", "accept-edits", "smart-approve", "auto-approve"]),
    ).toBe("auto-approve");
    expect(nativeModeId("approval-required", ["read-only", "auto", "full-access"])).toBeUndefined();
    expect(nativeModeId("auto-accept-edits", ["auto"])).toBeUndefined();
    // DeepSeek Harness 的沙箱档位:完整矩阵见下面的专门用例,这里只留"完全访问"的泛化路径
    expect(
      nativeModeId("full-access", ["read-only", "workspace-write", "danger-full-access"]),
    ).toBe("danger-full-access");
  });

  it("codex-acp 的档位(带 agent-full-access):三档各有对应,Auto review 不算", () => {
    const codex = ["read-only", "workspace-write", "agent", "agent-full-access"];
    expect(nativeModeId("approval-required", codex)).toBe("read-only");
    expect(nativeModeId("auto-accept-edits", codex)).toBe("workspace-write");
    // codex 没有分类器档,smart-approve 退到最严格的 read-only
    expect(nativeModeId("smart-approve", codex)).toBe("read-only");
    expect(nativeModeId("full-access", codex)).toBe("agent-full-access");
    expect(runtimeModeOfNative("read-only", codex)).toBe("approval-required");
    expect(runtimeModeOfNative("workspace-write", codex)).toBe("auto-accept-edits");
    expect(runtimeModeOfNative("agent-full-access", codex)).toBe("full-access");
    expect(runtimeModeOfNative("agent", codex)).toBeUndefined();
  });

  it("Factory Droid 的档位(带 auto-high,0.233.0 实测):四档各有对应,spec 是计划档不算", () => {
    const factory = ["normal", "spec", "auto-low", "auto-medium", "auto-high"];
    expect(nativeModeId("approval-required", factory)).toBe("normal");
    expect(nativeModeId("auto-accept-edits", factory)).toBe("auto-low");
    // auto-medium 是 agent 侧按风险分级自动批准,就是分类器审批
    expect(nativeModeId("smart-approve", factory)).toBe("auto-medium");
    expect(nativeModeId("full-access", factory)).toBe("auto-high");
    expect(runtimeModeOfNative("normal", factory)).toBe("approval-required");
    expect(runtimeModeOfNative("auto-low", factory)).toBe("auto-accept-edits");
    expect(runtimeModeOfNative("auto-medium", factory)).toBe("smart-approve");
    expect(runtimeModeOfNative("auto-high", factory)).toBe("full-access");
    expect(runtimeModeOfNative("spec", factory)).toBeUndefined();
    // 没有 auto-high 签名不认 Factory 那一套
    expect(nativeModeId("full-access", ["normal", "auto-low"])).toBeUndefined();
    expect(runtimeModeOfNative("auto-low", ["normal", "auto-low"])).toBeUndefined();
  });

  it("DeepSeek Harness 的沙箱档位(0.14.0 实测 probe):受监督映到 read-only 才真监督", () => {
    // 实测:workspace-write 下工作区内写入一个权限请求都不发,不映射受监督就形同虚设
    const deepseek = ["read-only", "workspace-write", "danger-full-access"];
    expect(nativeModeId("approval-required", deepseek)).toBe("read-only");
    expect(nativeModeId("auto-accept-edits", deepseek)).toBe("workspace-write");
    // dsh 没有分类器档,smart-approve 退到最严格的 read-only
    expect(nativeModeId("smart-approve", deepseek)).toBe("read-only");
    expect(nativeModeId("full-access", deepseek)).toBe("danger-full-access");
    expect(runtimeModeOfNative("read-only", deepseek)).toBe("approval-required");
    expect(runtimeModeOfNative("workspace-write", deepseek)).toBe("auto-accept-edits");
    expect(runtimeModeOfNative("danger-full-access", deepseek)).toBe("full-access");
    // codex 也有 read-only / workspace-write 同名档位,带 agent-full-access 时必须走 codex 那一套
    const codex = ["read-only", "workspace-write", "agent", "agent-full-access"];
    expect(nativeModeId("full-access", codex)).toBe("agent-full-access");
    expect(nativeModeId("full-access", deepseek)).toBe("danger-full-access");
    // 缺 danger-full-access 不算 deepseek 那一套(比如只有前两个同名档位的别的 agent)
    expect(nativeModeId("approval-required", ["read-only", "workspace-write"])).toBeUndefined();
  });

  it("Qoder CLI 的权限档(带 dontAsk 签名,1.1.86 实测):auto 是分类器审批,dontAsk 不映射", () => {
    const qoder = ["default", "acceptEdits", "auto", "dontAsk", "yolo"];
    expect(nativeModeId("approval-required", qoder)).toBe("default");
    expect(nativeModeId("auto-accept-edits", qoder)).toBe("acceptEdits");
    expect(nativeModeId("smart-approve", qoder)).toBe("auto");
    expect(nativeModeId("full-access", qoder)).toBe("yolo");
    expect(runtimeModeOfNative("default", qoder)).toBe("approval-required");
    expect(runtimeModeOfNative("acceptEdits", qoder)).toBe("auto-accept-edits");
    expect(runtimeModeOfNative("auto", qoder)).toBe("smart-approve");
    expect(runtimeModeOfNative("yolo", qoder)).toBe("full-access");
    // dontAsk 是拒绝而不是询问,不硬套到任何权限档
    expect(runtimeModeOfNative("dontAsk", qoder)).toBeUndefined();
    expect(nativeModeId("smart-approve", ["default", "auto", "yolo"])).toBeUndefined();
    expect(runtimeModeOfNative("auto", ["default", "auto", "yolo"])).toBeUndefined();
  });
});

describe("runtimeModeOfNative", () => {
  it("原生模式反查权限模式,对应不上的不猜", () => {
    expect(runtimeModeOfNative("acceptEdits")).toBe("auto-accept-edits");
    expect(runtimeModeOfNative("default")).toBe("approval-required");
    expect(runtimeModeOfNative("ask")).toBe("approval-required");
    expect(runtimeModeOfNative("smart-approve")).toBe("smart-approve");
    expect(runtimeModeOfNative("bypassPermissions")).toBe("full-access");
    expect(runtimeModeOfNative("auto")).toBeUndefined();
    expect(runtimeModeOfNative("workspace-write")).toBeUndefined();
    expect(runtimeModeOfNative("plan")).toBeUndefined();
  });
});

describe("autoPermissionOption", () => {
  const cwd = mkdtempSync(join(tmpdir(), "zulv-perm-"));

  it("切换模式(退出计划)的请求在哪一档都问用户", () => {
    for (const mode of [
      "approval-required",
      "auto-accept-edits",
      "smart-approve",
      "full-access",
    ] as const)
      expect(
        autoPermissionOption(mode, request({ kind: "switch_mode", paths: [] }), cwd),
      ).toBeNull();
  });

  it("approval-required 一律问", () => {
    expect(autoPermissionOption("approval-required", request({}), cwd)).toBeNull();
  });

  it("smart-approve 一律问(分类器在 agent 侧,zulv 收到的已是有风险的)", () => {
    expect(autoPermissionOption("smart-approve", request({}), cwd)).toBeNull();
    expect(
      autoPermissionOption("smart-approve", request({ kind: "execute", paths: [] }), cwd),
    ).toBeNull();
    expect(
      autoPermissionOption(
        "smart-approve",
        request({ kind: "edit", paths: [join(cwd, "a.ts")] }),
        cwd,
      ),
    ).toBeNull();
  });

  it("full-access 批准一切,优先一次性的", () => {
    expect(autoPermissionOption("full-access", request({ kind: "execute", paths: [] }), cwd)).toBe(
      "once",
    );
    expect(
      autoPermissionOption(
        "full-access",
        request({ options: [{ optionId: "always", kind: "allow_always" }] }),
        cwd,
      ),
    ).toBe("always");
  });

  it("没有批准选项就问", () => {
    expect(
      autoPermissionOption(
        "full-access",
        request({ options: [{ optionId: "no", kind: "reject_once" }] }),
        cwd,
      ),
    ).toBeNull();
  });

  it("auto-accept-edits 只批准线程目录里的文件改动", () => {
    expect(autoPermissionOption("auto-accept-edits", request({}), cwd)).toBe("once");
    expect(
      autoPermissionOption("auto-accept-edits", request({ paths: [join(cwd, "src/b.ts")] }), cwd),
    ).toBe("once");
    expect(autoPermissionOption("auto-accept-edits", request({ paths: ["../x"] }), cwd)).toBeNull();
    expect(
      autoPermissionOption("auto-accept-edits", request({ paths: ["/etc/hosts"] }), cwd),
    ).toBeNull();
    // 其余的照常问:命令、路径不明、一个在外面就整体问
    expect(autoPermissionOption("auto-accept-edits", request({ kind: "execute" }), cwd)).toBeNull();
    expect(autoPermissionOption("auto-accept-edits", request({ paths: [] }), cwd)).toBeNull();
    expect(autoPermissionOption("auto-accept-edits", request({ kind: undefined }), cwd)).toBeNull();
    expect(
      autoPermissionOption("auto-accept-edits", request({ paths: ["a.txt", "/tmp/other"] }), cwd),
    ).toBeNull();
  });
});

describe("isWithin", () => {
  it("符号链接指到目录外不算在里面", () => {
    const root = mkdtempSync(join(tmpdir(), "zulv-perm-"));
    const outside = mkdtempSync(join(tmpdir(), "zulv-out-"));
    mkdirSync(join(root, "real"));
    symlinkSync(outside, join(root, "link"));
    expect(isWithin(root, "real/new.txt")).toBe(true);
    expect(isWithin(root, "link/new.txt")).toBe(false);
    expect(isWithin(root, "../escape")).toBe(false);
  });
});

describe("permissionPaths", () => {
  it("收集 locations、diff 和常见参数里的路径(去重)", () => {
    expect(
      permissionPaths({
        locations: [{ path: "/w/a.ts" }, { line: 3 }],
        content: [{ type: "diff", path: "/w/a.ts" }, { type: "content" }],
        rawInput: { file_path: "/w/b.ts", command: "x" },
      }),
    ).toEqual(["/w/a.ts", "/w/b.ts"]);
    expect(permissionPaths({})).toEqual([]);
  });
});
