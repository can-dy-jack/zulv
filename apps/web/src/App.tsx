import { SUPPORTED_LOCALES } from "@zulv/shared/i18n";
import { Outlet, useNavigate, useParams, useRouterState, useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { listCommands, useCommands, useShortcutHost } from "./commands/registry.ts";
import { formatShortcut, isMacPlatform, isShortcutId, SHORTCUTS } from "./commands/shortcuts.ts";
import { DevPanel } from "./panels/DevPanel.tsx";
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
import { UsageDialog } from "./usage/UsageDialog.tsx";
import { AgentVersionsDialog } from "./agents/AgentVersionsDialog.tsx";
import { SettingsDialog } from "./settings/SettingsDialog.tsx";
import { Sidebar } from "./sidebar/Sidebar.tsx";
import { projectLabel, resolveScope, useProjectScope } from "./sidebar/sidebarThreads.ts";
import { localeController, useTranslation } from "./i18n/index.ts";
import { themeController, useFonts } from "./theme/index.ts";
import { Titlebar } from "./layout/Titlebar.tsx";
import { CommandPalette, type PaletteItem } from "./ui/CommandPalette.tsx";
import {
  SplitGroup,
  SplitHandle,
  SplitPanel,
  usePanelRef,
  withUserIntent,
} from "./ui/Resizable.tsx";

const THEME_MODES = ["system", "light", "dark"] as const;
const LANGUAGE_CHOICES = ["system", ...SUPPORTED_LOCALES] as const;

/** 根路由的布局:连接横幅、侧栏、标题栏控件;当前页面(空状态或线程)由 `<Outlet/>` 渲染。 */
/** 侧栏顶行最右边的全局搜索按钮占的宽度(按钮 + 右边距 + 和左边控件的间隔),最大字号档的按钮也放得下。 */
const SIDEBAR_SEARCH_SLOT = 44;

/**
 * 侧栏最窄也要容得下浮在它顶部的标题栏控件(红绿灯 + 收起按钮 + 前进后退)和它自己顶行最右边的搜索按钮,
 * 否则控件会溢出到主区上、两边会叠在一起。
 */
function sidebarMinWidth() {
  const style = getComputedStyle(document.documentElement);
  const px = (name: string) => Number.parseFloat(style.getPropertyValue(name)) || 0;
  return Math.max(
    200,
    px("--traffic-light-width") + px("--titlebar-controls-width") + SIDEBAR_SEARCH_SLOT,
  );
}

export function App() {
  const { t } = useTranslation();
  const state = useStore(shell.store);
  const status = useConnectionStatus();
  const authError = useAuthError();
  const navigate = useNavigate();
  const selectedThreadId = useParams({ strict: false }).threadId ?? null;
  const draftProjectId = useSearch({ strict: false }).project ?? null;
  const sidebarRef = usePanelRef();
  // 界面字号的档位会改标题栏控件的宽度(base.css),换档时重新渲染,sidebarMinWidth 才读到新值
  useFonts();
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
  const fullscreen = useRouterState({ select: (s) => s.location.pathname === "/tokens" });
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
  const [scopeProjectId, setScopeProjectId] = useProjectScope();
  const scopes = useScopes();
  const nav = useHistoryNav();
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
    { id: "palette", title: t("palette.title"), group: view, hidden: true, run: togglePalette },
    {
      id: "settings",
      title: t("shortcuts.settings"),
      group: view,
      run: () => setSettingsOpen(true),
    },
    { id: "toggle-sidebar", title: t("shortcuts.toggle-sidebar"), group: view, run: toggleSidebar },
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
      data-sidebar-animating={sidebarAnimating ? "" : undefined}
    >
      {/* 整条工具行的拖拽区。必须是文档里最靠前的拖拽元素:后出现的 no-drag(按钮、分隔条、浮层)才能挖掉它 */}
      <div className="titlebar-drag" />
      {status !== "open" && (
        <div className="connection-banner">
          {authError !== null ? t("app.noAccess") : t("app.connecting")}
        </div>
      )}
      <div className="app">
        {fullscreen ? (
          <Outlet />
        ) : (
          <SplitGroup id="shell" orientation="horizontal">
            <SplitPanel
              id="sidebar"
              panelRef={sidebarRef}
              defaultSize="260px"
              minSize={`${sidebarMinWidth()}px`}
              maxSize="480px"
              collapsible
              fixedPixels
              onSize={syncCollapsedFromSize}
            >
              <Sidebar
                state={state}
                selectedThreadId={selectedThreadId}
                collapsed={sidebarCollapsed}
                scope={scope}
                onScopeChange={setScopeProjectId}
                onSelect={(threadId) => void selectThread(threadId)}
                onNewThread={() => setNewThreadOpen(true)}
                onAddProject={async (path) => {
                  const project = await shell.addProject(path);
                  // 添加完直接开一个该项目的空线程;没有写权限就只添加项目
                  if (canWrite) void startNewThread(project.id, false);
                }}
                onOpenSettings={() => setSettingsOpen(true)}
                onOpenUsage={() => setUsageOpen(true)}
                onOpenVersions={() => setVersionsOpen(true)}
                onOpenPalette={() => setPaletteOpen(true)}
              />
            </SplitPanel>
            <SplitHandle orientation="horizontal" />
            <SplitPanel id="main" minSize="360px">
              <Outlet />
            </SplitPanel>
          </SplitGroup>
        )}
      </div>
      {/* 必须排在各个拖拽区之后:Electron 按文档顺序叠加拖拽/非拖拽区域,后出现的 no-drag 才能挖掉下面的拖拽区 */}
      {status === "open" && !fullscreen && (
        <Titlebar sidebarCollapsed={sidebarCollapsed} onToggleSidebar={toggleSidebar} />
      )}
      <GalleryHost />
      <BrowserLayer />
      <UsageDialog open={usageOpen} onOpenChange={setUsageOpen} />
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
      />
      <DevPanel />
    </div>
  );
}
