import { useEffect, useState } from "react";
import { DevPanel } from "./DevPanel.tsx";
import { newId, useAuthError, useConnectionStatus, useStore } from "./hooks.ts";
import { connection, shell } from "./runtime.ts";
import { Sidebar } from "./Sidebar.tsx";
import { ThreadView } from "./ThreadView.tsx";

export function App() {
  const state = useStore(shell.store);
  const status = useConnectionStatus();
  const authError = useAuthError();
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  useEffect(() => shell.start(), []);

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
    setSelectedThreadId(threadId);
  }

  return (
    <div className="app-root" data-banner={status !== "open" ? "" : undefined}>
      {status !== "open" && (
        <div className="connection-banner">
          {authError !== null
            ? "没有访问权限:请用服务端终端里 open: 打印的完整地址(含 #token=…),或一个新的配对链接(含 #pair=…)打开本页。"
            : "正在连接服务端…"}
        </div>
      )}
      <div className="app">
        <Sidebar
          state={state}
          selectedThreadId={selectedThreadId}
          onSelect={setSelectedThreadId}
          onCreateThread={(projectId, worktree) =>
            void createThread(projectId, worktree).catch(console.error)
          }
          onAddProject={async (path) => void (await shell.addProject(path))}
        />
        {selectedThreadId === null ? (
          <main className="thread">
            <div className="titlebar-drag" />
            <div className="empty">选择或新建一个线程</div>
          </main>
        ) : (
          <ThreadView
            key={selectedThreadId}
            threadId={selectedThreadId}
            onDeleted={() => setSelectedThreadId(null)}
          />
        )}
      </div>
      <DevPanel />
    </div>
  );
}
