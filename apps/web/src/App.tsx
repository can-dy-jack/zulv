import { Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { listCommands, useCommands, useShortcutHost } from "./commands/registry.ts";
import { formatShortcut, isMacPlatform, isShortcutId, SHORTCUTS } from "./commands/shortcuts.ts";
import { DevPanel } from "./DevPanel.tsx";
import { useHistoryNav } from "./historyNav.ts";
import { newId, useAuthError, useConnectionStatus, useScopes, useStore } from "./hooks.ts";
import { connection, shell } from "./runtime.ts";
import { SettingsDialog } from "./settings/SettingsDialog.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { themeController } from "./theme/index.ts";
import { Titlebar } from "./Titlebar.tsx";
import { CommandPalette, type PaletteItem } from "./ui/CommandPalette.tsx";
import {
  SplitGroup,
  SplitHandle,
  SplitPanel,
  usePanelRef,
  withUserIntent,
} from "./ui/Resizable.tsx";

/** 根路由的布局:连接横幅、侧栏、标题栏控件;当前页面(空状态或线程)由 `<Outlet/>` 渲染。 */
export function App() {
  const state = useStore(shell.store);
  const status = useConnectionStatus();
  const authError = useAuthError();
  const navigate = useNavigate();
  const selectedThreadId = useParams({ strict: false }).threadId ?? null;
  const sidebarRef = usePanelRef();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const toggleSidebar = () => {
    const panel = sidebarRef.current;
    if (panel !== null)
      withUserIntent(() => (panel.isCollapsed() ? panel.expand() : panel.collapse()));
  };
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const scopes = useScopes();
  const nav = useHistoryNav();
  useEffect(() => shell.start(), []);
  const selectThread = (threadId: string) =>
    navigate({ to: "/threads/$threadId", params: { threadId } });

  async function createThread(projectId: string, worktree: boolean) {
    const threadId = newId();
    await connection.request("dispatchCommand", {
      type: "thread.create",
      commandId: newId(),
      threadId,
      projectId,
      title: worktree ? "新 worktree 线程" : "新线程",
      ...(worktree ? { worktree: true } : {}),
    });
    await selectThread(threadId);
  }

  const { projects, threads } = state.shell;
  const currentProject = projects.find(
    (project) =>
      project.id ===
      (threads.find((item) => item.thread.id === selectedThreadId)?.thread.projectId ??
        projects[0]?.id),
  );
  const canCreate = scopes.has("write") && currentProject !== undefined;
  const togglePalette = () => {
    if (paletteOpen) setPaletteOpen(false);
    else if (document.querySelector('[role="dialog"]') === null) setPaletteOpen(true);
  };

  useShortcutHost();
  useCommands([
    { id: "palette", title: "命令面板", group: "视图", hidden: true, run: togglePalette },
    { id: "settings", title: "打开设置", group: "视图", run: () => setSettingsOpen(true) },
    { id: "toggle-sidebar", title: "收起/展开侧栏", group: "视图", run: toggleSidebar },
    { id: "go-back", title: "后退", group: "视图", enabled: nav.canGoBack, run: nav.back },
    { id: "go-forward", title: "前进", group: "视图", enabled: nav.canGoForward, run: nav.forward },
    {
      id: "new-thread",
      title: `新线程${currentProject === undefined ? "" : `(${currentProject.name})`}`,
      group: "线程",
      enabled: canCreate,
      run: () => void createThread(currentProject!.id, false).catch(console.error),
    },
    {
      id: "new-worktree-thread",
      title: `新 worktree 线程${currentProject === undefined ? "" : `(${currentProject.name})`}`,
      group: "线程",
      enabled: canCreate && currentProject?.isGit === true,
      keywords: ["git", "branch", "分支"],
      run: () => void createThread(currentProject!.id, true).catch(console.error),
    },
    {
      id: "theme-system",
      title: "外观:跟随系统",
      group: "外观",
      run: () => themeController.setMode("system"),
    },
    {
      id: "theme-light",
      title: "外观:浅色",
      group: "外观",
      run: () => themeController.setMode("light"),
    },
    {
      id: "theme-dark",
      title: "外观:深色",
      group: "外观",
      run: () => themeController.setMode("dark"),
    },
    ...threads
      .filter(({ thread }) => thread.id !== selectedThreadId)
      .map(({ thread }) => ({
        id: `thread:${thread.id}`,
        title: `${projects.find((project) => project.id === thread.projectId)?.name ?? ""} / ${thread.title}`,
        group: "切换线程",
        run: () => void selectThread(thread.id),
      })),
  ]);

  const mac = isMacPlatform();
  const paletteItems: PaletteItem[] = paletteOpen
    ? listCommands()
        .filter((command) => command.hidden !== true)
        .map((command) => ({
          id: command.id,
          title: command.title,
          group: command.group,
          ...(command.keywords === undefined ? {} : { keywords: command.keywords }),
          ...(isShortcutId(command.id)
            ? { shortcut: formatShortcut(SHORTCUTS[command.id].keys, mac) }
            : {}),
          // 等面板关闭、焦点还回去以后再执行,否则"聚焦输入框"之类会被抢回焦点
          onSelect: () => {
            setPaletteOpen(false);
            setTimeout(command.run, 60);
          },
        }))
    : [];

  return (
    <div
      className="app-root"
      data-banner={status !== "open" ? "" : undefined}
      data-sidebar={sidebarCollapsed ? "collapsed" : undefined}
    >
      {/* 整条工具行的拖拽区。必须是文档里最靠前的拖拽元素:后出现的 no-drag(按钮、分隔条、浮层)才能挖掉它 */}
      <div className="titlebar-drag" />
      {status !== "open" && (
        <div className="connection-banner">
          {authError !== null
            ? "没有访问权限:请用服务端终端里 open: 打印的完整地址(含 #token=…),或一个新的配对链接(含 #pair=…)打开本页。"
            : "正在连接服务端…"}
        </div>
      )}
      <div className="app">
        <SplitGroup id="shell" orientation="horizontal">
          <SplitPanel
            id="sidebar"
            panelRef={sidebarRef}
            defaultSize="260px"
            minSize="200px"
            maxSize="480px"
            collapsible
            fixedPixels
            onSize={({ asPercentage }) => setSidebarCollapsed(asPercentage === 0)}
          >
            <Sidebar
              state={state}
              selectedThreadId={selectedThreadId}
              collapsed={sidebarCollapsed}
              onSelect={(threadId) => void selectThread(threadId)}
              onCreateThread={(projectId, worktree) =>
                void createThread(projectId, worktree).catch(console.error)
              }
              onAddProject={async (path) => void (await shell.addProject(path))}
              onOpenSettings={() => setSettingsOpen(true)}
              onOpenPalette={() => setPaletteOpen(true)}
            />
          </SplitPanel>
          <SplitHandle orientation="horizontal" />
          <SplitPanel id="main" minSize="360px">
            <Outlet />
          </SplitPanel>
        </SplitGroup>
      </div>
      {/* 必须排在各个拖拽区之后:Electron 按文档顺序叠加拖拽/非拖拽区域,后出现的 no-drag 才能挖掉下面的拖拽区 */}
      {status === "open" && (
        <Titlebar sidebarCollapsed={sidebarCollapsed} onToggleSidebar={toggleSidebar} />
      )}
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} items={paletteItems} />
      <DevPanel />
    </div>
  );
}
