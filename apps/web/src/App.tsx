import { SUPPORTED_LOCALES } from "@zulv/shared/i18n";
import { Outlet, useNavigate, useParams, useRouterState, useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { listCommands, useCommands, useShortcutHost } from "./commands/registry.ts";
import { formatShortcut, isMacPlatform, isShortcutId, useShortcuts } from "./commands/shortcuts.ts";
import { BrowserLayer } from "./browser/BrowserLayer.tsx";
import { GalleryHost } from "./gallery/GalleryHost.tsx";
import { useHistoryNav } from "./layout/historyNav.ts";
import { useAuthError, useConnectionStatus, useScopes, useStore } from "./state/hooks.ts";
import { rememberNewThreadProject } from "./new-thread/defaultTarget.ts";
import { NewThreadDialog } from "./new-thread/NewThreadDialog.tsx";
import { shell } from "./state/runtime.ts";
import {
  CLOSE_SETTINGS_EVENT,
  OPEN_SETTINGS_EVENT,
  type SettingsPageId,
} from "./settings/openSettings.ts";
import { useNotifications } from "./notifications/useNotifications.ts";
import { PromptCloudDialog } from "./usage/PromptCloudDialog.tsx";
import { UsageDialog } from "./usage/UsageDialog.tsx";
import { AgentVersionsDialog } from "./agents/AgentVersionsDialog.tsx";
import { SettingsDialog } from "./settings/SettingsDialog.tsx";
import { AddProjectDialog } from "./sidebar/AddProjectDialog.tsx";
import { Sidebar } from "./sidebar/Sidebar.tsx";
import { projectLabel, resolveScope, useProjectScope } from "./sidebar/sidebarThreads.ts";
import { localeController, useTranslation } from "./i18n/index.ts";
import { themeController } from "./theme/index.ts";
import { ThemeDecor } from "./theme/decor/ThemeDecor.tsx";
import { ChannelMarker } from "./layout/ChannelMarker.tsx";
import { Titlebar } from "./layout/Titlebar.tsx";
import { WindowMenuButton } from "./layout/WindowMenuButton.tsx";
import { CommandPalette, type PaletteItem } from "./ui/CommandPalette.tsx";
import { Toaster } from "./ui/Toast.tsx";
import { ShellLayout } from "./layout/ShellLayout.tsx";
import { usePanelRef, withUserIntent } from "./ui/Resizable.tsx";
import { threadViewPrefsController, useThreadViewPrefs } from "./thread/threadViewPrefs.ts";

const THEME_MODES = ["system", "light", "dark"] as const;
const LANGUAGE_CHOICES = ["system", ...SUPPORTED_LOCALES] as const;

/** 根路由的布局:连接横幅、侧栏、标题栏控件;当前页面(空状态或线程)由 `<Outlet/>` 渲染。 */
export function App() {
  const { t } = useTranslation();
  const state = useStore(shell.store);
  const status = useConnectionStatus();
  const authError = useAuthError();
  const navigate = useNavigate();
  const selectedThreadId = useParams({ strict: false }).threadId ?? null;
  const draftProjectId = useSearch({ strict: false }).project ?? null;
  const sidebarRef = usePanelRef();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarAnimating, setSidebarAnimating] = useState(false);
  const animatingTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // onSize 回调里读不到最新 state,用 ref 镜像
  const animatingRef = useRef(false);
  useEffect(
    () => () => {
      clearTimeout(animatingTimer.current);
      animatingRef.current = false;
    },
    [],
  );
  const toggleSidebar = () => {
    const panel = sidebarRef.current;
    if (panel === null) return;
    const collapsing = !panel.isCollapsed();
    // 折叠状态要和 animating 同一提交生效:header 的 padding-left 与面板宽度同步开始过渡
    setSidebarCollapsed(collapsing);
    // 只在按钮/快捷键触发的收起展开期间开启过渡,拖拽和窗口缩放保持跟手
    animatingRef.current = true;
    setSidebarAnimating(true);
    clearTimeout(animatingTimer.current);
    animatingTimer.current = setTimeout(() => {
      animatingRef.current = false;
      setSidebarAnimating(false);
    }, 300);
    withUserIntent(() => (collapsing ? panel.collapse() : panel.expand()));
  };
  // 过渡期间 flex-grow 在渐变,onSize 会一路报中间百分比;那时状态以 toggleSidebar 设置的为准,
  // 否则会被反复写回 false,header 内容卡在最左直到动画末帧才跳回来
  const syncCollapsedFromSize = (size: { readonly asPercentage: number }) => {
    if (!animatingRef.current) setSidebarCollapsed(size.asPercentage === 0);
  };
  const [usageOpen, setUsageOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [promptCloudOpen, setPromptCloudOpen] = useState(false);
  const fullscreen = useRouterState({
    select: (s) =>
      s.location.pathname === "/tokens" ||
      s.location.pathname === "/tokens/credits" ||
      s.location.pathname === "/prompts",
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsPage, setSettingsPage] = useState<SettingsPageId | null>(null);
  useEffect(() => {
    const onOpen = (event: Event) => {
      setSettingsPage((event as CustomEvent<SettingsPageId>).detail);
      setSettingsOpen(true);
    };
    const onClose = () => setSettingsOpen(false);
    window.addEventListener(OPEN_SETTINGS_EVENT, onOpen);
    window.addEventListener(CLOSE_SETTINGS_EVENT, onClose);
    return () => {
      window.removeEventListener(OPEN_SETTINGS_EVENT, onOpen);
      window.removeEventListener(CLOSE_SETTINGS_EVENT, onClose);
    };
  }, []);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [newThreadOpen, setNewThreadOpen] = useState(false);
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [scopeProjectId, setScopeProjectId] = useProjectScope();
  const scopes = useScopes();
  const nav = useHistoryNav();
  const { mascot: mascotOn } = useThreadViewPrefs();
  useEffect(() => shell.start(), []);
  useNotifications({
    viewingThreadId: selectedThreadId,
    openThread: (threadId) => void navigate({ to: "/threads/$threadId", params: { threadId } }),
  });
  const selectThread = (threadId: string) =>
    navigate({ to: "/threads/$threadId", params: { threadId } });

  // 新线程先只是页面里的草稿,第一条消息发出时才真正创建(见 NewThreadView)
  const startNewThread = (projectId: string, worktree: boolean) => {
    rememberNewThreadProject(projectId);
    return navigate({ to: "/new", search: { project: projectId, worktree } });
  };

  const { projects, threads } = state.shell;
  const scope = resolveScope(scopeProjectId, projects);
  const noProject = t("sidebar.noProject");
  const selectedProjectId =
    threads.find((item) => item.thread.id === selectedThreadId)?.thread.projectId ?? null;
  const currentProject = projects.find(
    (project) =>
      project.id === (selectedProjectId ?? draftProjectId ?? scope?.id ?? projects[0]?.id),
  );
  const canWrite = scopes.has("write");
  const canAdmin = scopes.has("admin");
  const openAddProject = () => setAddProjectOpen(true);
  const labelOf = (projectId: string) => {
    const project = projects.find((candidate) => candidate.id === projectId);
    return project === undefined ? "" : projectLabel(project, noProject);
  };
  const togglePalette = () => {
    if (paletteOpen) setPaletteOpen(false);
    else if (document.querySelector('[role="dialog"]') === null) setPaletteOpen(true);
  };

  const view = t("groups.view");
  const threadGroup = t("groups.thread");
  useShortcutHost();
  useCommands([
    {
      id: "add-project",
      title: t("commands.addProject"),
      group: t("groups.project"),
      enabled: canAdmin,
      run: openAddProject,
    },
    { id: "palette", title: t("palette.title"), group: view, hidden: true, run: togglePalette },
    {
      id: "settings",
      title: t("shortcuts.settings"),
      group: view,
      run: () => setSettingsOpen(true),
    },
    {
      id: "usage",
      title: t("usagePage.balances"),
      group: view,
      keywords: ["quota", "usage", "balance", "额度", "余额", "用量"],
      run: () => setUsageOpen(true),
    },
    {
      id: "open-prompt-library",
      title: t("prompts.title"),
      group: view,
      keywords: ["prompt", "prompts", "snippet", "template", "提示词", "词库", "模板"],
      run: () => void navigate({ to: "/prompts", search: {} }),
    },
    { id: "toggle-sidebar", title: t("shortcuts.toggle-sidebar"), group: view, run: toggleSidebar },
    {
      id: "toggle-mascot",
      title: t(mascotOn ? "commands.hideMascot" : "commands.showMascot"),
      group: view,
      keywords: ["panda", "mascot", "pet", "buddy", "熊猫", "吉祥物", "桌宠"],
      run: () => threadViewPrefsController.setMascot(!mascotOn),
    },
    {
      id: "go-back",
      title: t("shortcuts.go-back"),
      group: view,
      enabled: nav.canGoBack,
      run: nav.back,
    },
    {
      id: "go-forward",
      title: t("shortcuts.go-forward"),
      group: view,
      enabled: nav.canGoForward,
      run: nav.forward,
    },
    {
      id: "new-thread",
      title: t("shortcuts.new-thread"),
      group: threadGroup,
      enabled: canWrite,
      run: () => setNewThreadOpen(true),
    },
    {
      id: "new-worktree-thread",
      title:
        currentProject === undefined
          ? t("app.newWorktreeThread")
          : t("commands.newWorktreeThreadIn", {
              project: projectLabel(currentProject, noProject),
            }),
      group: threadGroup,
      enabled: canWrite && currentProject?.isGit === true,
      keywords: ["git", "branch", "分支"],
      run: () => void startNewThread(currentProject!.id, true),
    },
    ...THEME_MODES.map((mode) => ({
      id: `theme-${mode}`,
      title: t(`commands.theme.${mode}`),
      group: t("groups.appearance"),
      run: () => themeController.setMode(mode),
    })),
    ...LANGUAGE_CHOICES.map((choice) => ({
      id: `language-${choice}`,
      title: t(`commands.language.${choice}`),
      group: t("groups.language"),
      keywords: ["language", "语言", "語言"],
      run: () => localeController.setPreference(choice),
    })),
    ...threads
      .filter(({ thread }) => thread.id !== selectedThreadId)
      .map(({ thread }) => ({
        id: `thread:${thread.id}`,
        title: `${labelOf(thread.projectId)} / ${thread.title}`,
        group: t("groups.switchThread"),
        run: () => void selectThread(thread.id),
      })),
  ]);

  const mac = isMacPlatform();
  const { bindings: shortcuts } = useShortcuts();
  const paletteItems: PaletteItem[] = paletteOpen
    ? listCommands()
        .filter((command) => command.hidden !== true)
        .map((command) => {
          const shortcut = isShortcutId(command.id)
            ? formatShortcut(shortcuts[command.id], mac)
            : "";
          return {
            id: command.id,
            title: command.title,
            group: command.group,
            ...(command.keywords === undefined ? {} : { keywords: command.keywords }),
            ...(shortcut === "" ? {} : { shortcut }),
            // 等面板关闭、焦点还回去以后再执行,否则"聚焦输入框"之类会被抢回焦点
            onSelect: () => {
              setPaletteOpen(false);
              setTimeout(command.run, 60);
            },
          };
        })
    : [];

  return (
    <div
      className="app-root"
      data-banner={status !== "open" ? "" : undefined}
      data-sidebar={sidebarCollapsed ? "collapsed" : undefined}
      data-sidebar-animating={sidebarAnimating ? "" : undefined}
    >
      {/* 整条工具行的拖拽区。必须是文档里最靠前的拖拽元素:后出现的 no-drag(按钮、分隔条、浮层)才能挖掉它 */}
      <div className="titlebar-drag" />
      <ChannelMarker />
      <ThemeDecor />
      {status !== "open" && (
        <div className="connection-banner">
          {authError !== null ? t("app.noAccess") : t("app.connecting")}
        </div>
      )}
      <div className="app">
        {fullscreen ? (
          <Outlet />
        ) : (
          <ShellLayout
            collapsible
            sidebarRef={sidebarRef}
            onSidebarSize={syncCollapsedFromSize}
            sidebar={
              <Sidebar
                state={state}
                selectedThreadId={selectedThreadId}
                collapsed={sidebarCollapsed}
                scope={scope}
                onScopeChange={setScopeProjectId}
                onSelect={(threadId) => void selectThread(threadId)}
                onNewThread={() => setNewThreadOpen(true)}
                onAddProject={openAddProject}
                onOpenSettings={() => setSettingsOpen(true)}
                onOpenUsage={() => setUsageOpen(true)}
                onOpenVersions={() => setVersionsOpen(true)}
                onOpenPalette={() => setPaletteOpen(true)}
                onOpenPromptCloud={() => setPromptCloudOpen(true)}
              />
            }
          >
            <Outlet />
          </ShellLayout>
        )}
      </div>
      {/* 必须排在各个拖拽区之后:Electron 按文档顺序叠加拖拽/非拖拽区域,后出现的 no-drag 才能挖掉下面的拖拽区 */}
      {status === "open" && !fullscreen && (
        <Titlebar sidebarCollapsed={sidebarCollapsed} onToggleSidebar={toggleSidebar} />
      )}
      {/* Windows 桌面版左上角的应用菜单(服务端连不上时也要能点开"打开日志目录") */}
      <WindowMenuButton />
      <GalleryHost />
      <Toaster />
      <BrowserLayer />
      <UsageDialog open={usageOpen} onOpenChange={setUsageOpen} />
      <PromptCloudDialog open={promptCloudOpen} onOpenChange={setPromptCloudOpen} />
      <AgentVersionsDialog open={versionsOpen} onOpenChange={setVersionsOpen} />
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={(open) => {
          setSettingsOpen(open);
          if (!open) setSettingsPage(null);
        }}
        page={settingsPage}
      />
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} items={paletteItems} />
      <NewThreadDialog
        open={newThreadOpen}
        onOpenChange={setNewThreadOpen}
        projects={projects}
        preferredProjectId={scope?.id ?? selectedProjectId}
        onCreate={(projectId, worktree) => void startNewThread(projectId, worktree)}
        onAddProject={canAdmin ? openAddProject : undefined}
      />
      {/* 放在这里而不是侧栏里:全屏页面(用量、词库)没有侧栏,⌘N 仍然能添加项目 */}
      <AddProjectDialog
        open={addProjectOpen}
        onOpenChange={setAddProjectOpen}
        projects={projects}
        onAddProject={async (path) => {
          const project = await shell.addProject(path);
          // 添加完直接开一个该项目的空线程;没有写权限就只添加项目
          if (canWrite) void startNewThread(project.id, false);
        }}
      />
    </div>
  );
}
