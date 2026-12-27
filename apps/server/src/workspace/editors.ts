import type { EditorInfo } from "@zulv/contracts";
import { launchSpec } from "@zulv/provider-core/server/launch";
import { execFile, spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

/**
 * "在编辑器中打开":服务端机器上装了哪些编辑器、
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
  /** 只在这些平台上按 `commands` 找(名字太常见、别的平台上是别的东西时用);不写就是都找。 */
  readonly platforms?: ReadonlyArray<NodeJS.Platform>;
  /** 交给命令的参数;不写就是只有路径一个参数。 */
  readonly args?: (path: string) => ReadonlyArray<string>;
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
  // Windows Terminal 的 `wt` 是 WindowsApps 里的应用别名;`-d` 指定起始目录
  {
    id: "windows-terminal",
    label: "Windows Terminal",
    kind: "terminal",
    commands: ["wt"],
    platforms: ["win32"],
    args: (path) => ["-d", path],
  },
];

/** 平台上的文件管理器叫什么(界面按它翻译名字)。 */
export function fileManagerVariant(platform: NodeJS.Platform): "finder" | "explorer" | "files" {
  return platform === "darwin" ? "finder" : platform === "win32" ? "explorer" : "files";
}

/** 怎么启动:`open -a <app>`(macOS 应用)、直接跑命令、或平台自带的打开方式。 */
type Launcher =
  | { readonly kind: "app"; readonly app: string }
  | {
      readonly kind: "command";
      readonly command: string;
      readonly args?: (path: string) => ReadonlyArray<string>;
    }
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
      { timeout: 3000, windowsHide: true },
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
  const pathVar = env.PATH ?? env.Path ?? "";
  for (const entry of pathVar.split(platform === "win32" ? ";" : delimiter)) {
    const dir = platform === "win32" ? entry.replace(/^"(.*)"$/, "$1") : entry;
    if (dir === "") continue;
    for (const ext of exts) {
      const path = join(dir, name + ext.toLowerCase());
      try {
        if (statSync(path).isFile()) return path;
      } catch {
        // Windows 的应用别名(WindowsApps 里的 wt.exe 这种)是特殊的重解析点,stat 跟不过去,但文件在、能启动
        if (platform === "win32" && existsSync(path)) return path;
      }
    }
  }
  return null;
}

/** Linux 上的 `zed` 也可能是 OpenZFS 的守护进程:问一下版本,得是 Zed 才算。 */
async function isZedEditor(command: string): Promise<boolean> {
  try {
    const { stdout } = await exec(command, ["--version"], { timeout: 2000, windowsHide: true });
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
      { timeout: 3000, windowsHide: true },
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
      windowsHide: true,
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
    shell?: boolean,
  ) => Promise<void>;
}

/**
 * 起一个和服务端无关的进程(不等它结束、不接它的输出);`open` 这种马上返回的,等它的退出码。
 * `shell`:`command` 是已经转义好的一整行(Windows 的 `.cmd`,见 `launchSpec`),交给 cmd.exe 跑。
 */
function spawnDetached(
  command: string,
  args: ReadonlyArray<string>,
  ignoreExitCode = false,
  shell = false,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(command, [...args], {
      detached: true,
      stdio: "ignore",
      shell,
      env,
      // 只藏 cmd.exe 的控制台窗口(.cmd 编辑器)。直接起的是图形程序(资源管理器、Windows Terminal……):
      // windowsHide 会把 SW_HIDE 交给它,窗口第一次显示时照着它藏起来,应用打开了却看不见
      windowsHide: shell,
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
    if (def.platforms !== undefined && !def.platforms.includes(platform)) return null;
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
      return {
        info: { ...base, icon: null },
        launcher: {
          kind: "command",
          command,
          ...(def.args === undefined ? {} : { args: def.args }),
        },
      };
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
        const args = launcher.args?.(path) ?? [path];
        // Windows 的 .cmd(`code.cmd` 这种)只能经 cmd.exe 跑:按 cmd 的规则转义成一整行(见 launchSpec)。
        // 自己拼 `cmd /c "<命令>" "<路径>"` 的话,两边都带空格时 cmd 会剥掉头尾的引号,命令就断了。
        // `%` 和换行 cmd 转义不了,不接受
        if (platform === "win32" && /\.(cmd|bat)$/i.test(launcher.command)) {
          if (/["%\r\n]/.test(path)) throw new Error("The path contains unsupported characters.");
          const spec = launchSpec(launcher.command, args, { platform, env });
          return launch(spec.command, spec.args, false, spec.shell === true);
        }
        return launch(launcher.command, args);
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
