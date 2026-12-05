import { Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { DevPanel } from "./DevPanel.tsx";
import { newId, useAuthError, useConnectionStatus, useStore } from "./hooks.ts";
import { connection, shell } from "./runtime.ts";
import { SettingsDialog } from "./settings/SettingsDialog.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { Titlebar } from "./Titlebar.tsx";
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
  useEffect(() => shell.start(), []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === ",") {
        event.preventDefault();
        setSettingsOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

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
      <DevPanel />
    </div>
  );
}
