import type { EditorInfo } from "@zulv/contracts";
import { execFile, spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

/**
 * "在编辑器中打开"(照 Dispatch 的 OpenInPicker / Codex 的 Open 按钮):服务端机器上装了哪些编辑器、
 * 文件管理器、终端,以及把线程目录交给它们打开。文件系统归服务端,所以打开的总是服务端这台电脑上的
 * 应用;只有网页和服务端在同一台电脑上时才有意义(见 ws.ts 的 `localClient`)。
 * 只认这张表里的 id,路径由服务端按线程算出来,参数按数组传,不经过 shell。
 */
interface EditorDef {
  readonly id: string;
  readonly label: string;
  readonly kind: EditorInfo["kind"];
  /** PATH 上的命令名,按顺序找第一个。 */
  readonly commands?: ReadonlyArray<string>;
  /**
   * macOS 上的 .app(名字不含 .app),按顺序找第一个;找到就用 `open -a` 启动,图标也从这里取。
   * 改过名的应用可以写成对象:`label` 是找到它时显示的名字,`bundleIds` 用来确认是同一个应用
   * (名字太常见时,免得认错别人的 .app)。
   */
  readonly macApps?: ReadonlyArray<string | MacApp>;
}

interface MacApp {
  readonly app: string;
  readonly label?: string;
  readonly bundleIds?: ReadonlyArray<string>;
}

const EDITORS: ReadonlyArray<EditorDef> = [
  {
    id: "vscode",
    label: "VS Code",
    kind: "editor",
    commands: ["code"],
    macApps: ["Visual Studio Code"],
  },
  { id: "cursor", label: "Cursor", kind: "editor", commands: ["cursor"], macApps: ["Cursor"] },
  { id: "kiro", label: "Kiro", kind: "editor", commands: ["kiro"], macApps: ["Kiro"] },
  // Windsurf 改名成了 Devin(同一个应用,bundle id 还是 com.exafunction.windsurf)
  {
    id: "windsurf",
    label: "Windsurf",
    kind: "editor",
    commands: ["windsurf"],
    macApps: [
      { app: "Devin", label: "Devin", bundleIds: ["com.exafunction.windsurf"] },
      "Windsurf",
    ],
  },
  { id: "zed", label: "Zed", kind: "editor", commands: ["zeditor", "zed"], macApps: ["Zed"] },
  {
    id: "antigravity",
    label: "Antigravity",
    kind: "editor",
    commands: ["antigravity"],
    macApps: ["Antigravity"],
  },
  { id: "trae", label: "Trae", kind: "editor", commands: ["trae"], macApps: ["Trae"] },
  {
    id: "vscode-insiders",
    label: "VS Code Insiders",
    kind: "editor",
    commands: ["code-insiders"],
    macApps: ["Visual Studio Code - Insiders"],
  },
  {
    id: "vscodium",
    label: "VSCodium",
    kind: "editor",
    commands: ["codium"],
    macApps: ["VSCodium"],
  },
  {
    id: "sublime",
    label: "Sublime Text",
    kind: "editor",
    commands: ["subl"],
    macApps: ["Sublime Text"],
  },
  {
    id: "idea",
    label: "IntelliJ IDEA",
    kind: "editor",
    commands: ["idea"],
    macApps: ["IntelliJ IDEA", "IntelliJ IDEA Ultimate", "IntelliJ IDEA CE"],
  },
  {
    id: "webstorm",
    label: "WebStorm",
    kind: "editor",
    commands: ["webstorm"],
    macApps: ["WebStorm"],
  },
  {
    id: "pycharm",
    label: "PyCharm",
    kind: "editor",
    commands: ["pycharm"],
    macApps: ["PyCharm", "PyCharm Professional Edition", "PyCharm CE"],
  },
  { id: "goland", label: "GoLand", kind: "editor", commands: ["goland"], macApps: ["GoLand"] },
  { id: "xcode", label: "Xcode", kind: "editor", macApps: ["Xcode"] },
  { id: "file-manager", label: "", kind: "file-manager" },
  { id: "terminal", label: "Terminal", kind: "terminal", macApps: ["Terminal"] },
  { id: "iterm", label: "iTerm", kind: "terminal", macApps: ["iTerm"] },
  { id: "ghostty", label: "Ghostty", kind: "terminal", macApps: ["Ghostty"] },
  { id: "warp", label: "Warp", kind: "terminal", macApps: ["Warp"] },
];

/** 平台上的文件管理器叫什么(界面按它翻译名字)。 */
export function fileManagerVariant(platform: NodeJS.Platform): "finder" | "explorer" | "files" {
  return platform === "darwin" ? "finder" : platform === "win32" ? "explorer" : "files";
}

/** 怎么启动:`open -a <app>`(macOS 应用)、直接跑命令、或平台自带的打开方式。 */
type Launcher =
  | { readonly kind: "app"; readonly app: string }
  | { readonly kind: "command"; readonly command: string }
  | { readonly kind: "system" };

interface Found {
  readonly info: EditorInfo;
  readonly launcher: Launcher;
}

const macAppDirs = () => [
  "/Applications",
  join(homedir(), "Applications"),
  "/Applications/Utilities",
  "/System/Applications",
  "/System/Applications/Utilities",
];

async function bundleIdOf(appPath: string): Promise<string | null> {
  try {
    const { stdout } = await exec(
      "/usr/bin/plutil",
      ["-extract", "CFBundleIdentifier", "raw", "-o", "-", join(appPath, "Contents", "Info.plist")],
      { timeout: 3000 },
    );
    return stdout.trim();
  } catch {
    return null;
  }
}

async function findMacApp(
  apps: ReadonlyArray<string | MacApp>,
): Promise<{ readonly path: string; readonly label?: string } | null> {
  for (const entry of apps) {
    const app = typeof entry === "string" ? { app: entry } : entry;
    for (const dir of macAppDirs()) {
      const path = join(dir, `${app.app}.app`);
      if (!existsSync(path)) continue;
      if (app.bundleIds !== undefined && !app.bundleIds.includes((await bundleIdOf(path)) ?? ""))
        continue;
      return app.label === undefined ? { path } : { path, label: app.label };
    }
  }
  return null;
}

/** 在 PATH 里找命令(Windows 上带上 PATHEXT 的扩展名)。 */
export function findCommand(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const exts =
    platform === "win32" ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  for (const dir of (env.PATH ?? "").split(platform === "win32" ? ";" : delimiter)) {
    if (dir === "") continue;
    for (const ext of exts) {
      const path = join(dir, name + ext.toLowerCase());
      try {
        if (statSync(path).isFile()) return path;
      } catch {
        // 没有
      }
    }
  }
  return null;
}

/** Linux 上的 `zed` 也可能是 OpenZFS 的守护进程:问一下版本,得是 Zed 才算。 */
async function isZedEditor(command: string): Promise<boolean> {
  try {
    const { stdout } = await exec(command, ["--version"], { timeout: 2000 });
    return stdout.trim().startsWith("Zed");
  } catch {
    return false;
  }
}

function hasLinuxFileManager(env: NodeJS.ProcessEnv): boolean {
  return (
    (env.DISPLAY !== undefined || env.WAYLAND_DISPLAY !== undefined) &&
    findCommand("xdg-open", env, "linux") !== null
  );
}

/** macOS 应用的图标(64px PNG 的 data URL):读 Info.plist 里的图标文件,用系统的 sips 转。拿不到就 null。 */
async function macAppIcon(appPath: string): Promise<string | null> {
  let dir: string | null = null;
  try {
    const plist = join(appPath, "Contents", "Info.plist");
    const { stdout } = await exec(
      "/usr/bin/plutil",
      ["-extract", "CFBundleIconFile", "raw", "-o", "-", plist],
      { timeout: 3000 },
    );
    const name = stdout.trim();
    if (name === "") return null;
    const icns = join(
      appPath,
      "Contents",
      "Resources",
      name.endsWith(".icns") ? name : `${name}.icns`,
    );
    if (!existsSync(icns)) return null;
    dir = await mkdtemp(join(tmpdir(), "zulv-icon-"));
    const out = join(dir, "icon.png");
    await exec("/usr/bin/sips", ["-s", "format", "png", "-Z", "64", icns, "--out", out], {
      timeout: 5000,
    });
    return `data:image/png;base64,${(await readFile(out)).toString("base64")}`;
  } catch {
    return null;
  } finally {
    if (dir !== null) void rm(dir, { recursive: true, force: true });
  }
}

const LIST_TTL_MS = 60_000;

export interface EditorsOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  /** 测试用:替换真正的启动。 */
  readonly spawnDetached?: (
    command: string,
    args: ReadonlyArray<string>,
    ignoreExitCode?: boolean,
  ) => Promise<void>;
}

/** 起一个和服务端无关的进程(不等它结束、不接它的输出);`open` 这种马上返回的,等它的退出码。 */
function spawnDetached(
  command: string,
  args: ReadonlyArray<string>,
  ignoreExitCode = false,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(command, [...args], {
      detached: true,
      stdio: "ignore",
      shell: false,
      env,
      windowsHide: true,
    });
    let settled = false;
    const done = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error === undefined) resolve();
      else reject(error);
    };
    // 1.5 秒内以非 0 退出算失败(比如 `open -a` 找不到应用);还在跑就当已经打开
    const timer = setTimeout(() => {
      child.unref();
      done();
    }, 1500);
    child.once("error", (error) => done(error));
    child.once("exit", (code) =>
      done(
        ignoreExitCode || code === 0 || code === null
          ? undefined
          : new Error(`${command} exited with code ${code}`),
      ),
    );
  });
}

export function createEditors(options: EditorsOptions = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const launch = options.spawnDetached ?? spawnDetached;
  const icons = new Map<string, Promise<string | null>>();
  let cached: { at: number; list: Promise<Found[]> } | null = null;

  const iconOf = (appPath: string) => {
    let icon = icons.get(appPath);
    if (icon === undefined) {
      icon = macAppIcon(appPath);
      icons.set(appPath, icon);
    }
    return icon;
  };

  async function detect(def: EditorDef): Promise<Found | null> {
    const base = { id: def.id, label: def.label, kind: def.kind };
    if (def.kind === "file-manager") {
      if (platform === "linux" && !hasLinuxFileManager(env)) return null;
      const finder = platform === "darwin" ? "/System/Library/CoreServices/Finder.app" : null;
      return {
        info: {
          ...base,
          fileManager: fileManagerVariant(platform),
          icon: finder !== null && existsSync(finder) ? await iconOf(finder) : null,
        },
        launcher: { kind: "system" },
      };
    }
    if (platform === "darwin" && def.macApps !== undefined) {
      const app = await findMacApp(def.macApps);
      if (app !== null)
        return {
          info: { ...base, label: app.label ?? def.label, icon: await iconOf(app.path) },
          launcher: { kind: "app", app: app.path },
        };
    }
    for (const name of def.commands ?? []) {
      const command = findCommand(name, env, platform);
      if (command === null) continue;
      if (
        def.id === "zed" &&
        name === "zed" &&
        platform === "linux" &&
        !(await isZedEditor(command))
      )
        continue;
      return { info: { ...base, icon: null }, launcher: { kind: "command", command } };
    }
    return null;
  }

  const list = (): Promise<Found[]> => {
    if (cached !== null && Date.now() - cached.at < LIST_TTL_MS) return cached.list;
    const next = Promise.all(EDITORS.map(detect)).then((found) =>
      found.filter((entry): entry is Found => entry !== null),
    );
    cached = { at: Date.now(), list: next };
    next.catch(() => (cached = null));
    return next;
  };

  return {
    /** 这台电脑上能用的(表里的顺序),60 秒内复用上次的结果。 */
    async list(): Promise<EditorInfo[]> {
      return (await list()).map((entry) => entry.info);
    },
    /** 用这个编辑器打开目录;不认识或没装时抛错。 */
    async open(editorId: string, path: string): Promise<void> {
      const found = (await list()).find((entry) => entry.info.id === editorId);
      if (found === undefined) throw new UnavailableEditorError(editorId);
      const { launcher } = found;
      if (launcher.kind === "app") return launch("/usr/bin/open", ["-a", launcher.app, path]);
      if (launcher.kind === "command") {
        // Windows 的 .cmd 只能经 cmd.exe 跑:路径里不许有会被它解释的字符
        if (platform === "win32" && /\.(cmd|bat)$/i.test(launcher.command)) {
          if (/["%^&|<>\r\n]/.test(path))
            throw new Error("The path contains unsupported characters.");
          return launch(env.ComSpec ?? "cmd.exe", ["/d", "/c", launcher.command, path]);
        }
        return launch(launcher.command, [path]);
      }
      if (platform === "darwin") return launch("/usr/bin/open", [path]);
      // explorer.exe 打开成功也会以 1 退出
      if (platform === "win32") return launch("explorer.exe", [path], true);
      return launch("xdg-open", [path]);
    },
  };
}

export class UnavailableEditorError extends Error {
  readonly editorId: string;
  constructor(editorId: string) {
    super(`Editor not available: ${editorId}`);
    this.editorId = editorId;
  }
}

export type Editors = ReturnType<typeof createEditors>;
