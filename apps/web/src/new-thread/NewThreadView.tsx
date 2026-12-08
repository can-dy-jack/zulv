import { ConnectionLost } from "@zulv/client-runtime/connection";
import { isScratchProject, type Attachment, type Command } from "@zulv/contracts";
import { useEffect, useRef, useState } from "react";
import { pickInitialAgent, readLastAgent, writeLastAgent } from "../agents/agentChoice.ts";
import { useAgents } from "../agents/agents.ts";
import { Composer } from "../composer/Composer.tsx";
import emptyStyles from "./EmptyState.module.css";
import { newId, useConnectionStatus, useScopes, useStore } from "../state/hooks.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { NewThreadHero } from "./NewThreadHero.tsx";
import { ProviderModelPicker } from "../agents/ProviderModelPicker.tsx";
import {
  effectiveContextWindow,
  effectiveThinkingLevel,
  imagesBlocked,
  selectedModel,
} from "../agents/modelInfo.ts";
import { connection, shell } from "../state/runtime.ts";
import { ThreadHeader } from "../thread/ThreadHeader.tsx";

interface NewThreadViewProps {
  readonly projectId: string;
  readonly worktree: boolean;
  /** 项目不存在(地址过期,或项目已被移除):由路由决定回哪里。 */
  readonly onGone: () => void;
  /** 第一条消息发出、线程已经建好。 */
  readonly onCreated: (threadId: string) => void;
}

interface Attempt {
  readonly threadId: string;
  readonly create: Command;
  readonly message: Command;
}

const noop = () => {};

/**
 * 还没有保存的新线程:只存在于页面里,发出第一条消息时才在服务端创建线程(再接着发消息)。
 * 没发消息就离开,不会留下任何线程、worktree 或目录。
 */
export function NewThreadView({ projectId, worktree, onGone, onCreated }: NewThreadViewProps) {
  const { t } = useTranslation();
  const state = useStore(shell.store);
  const connectionStatus = useConnectionStatus();
  const scopes = useScopes();
  const canWrite = scopes.has("write");
  const agents = useAgents();
  const [pickedAgent, setPickedAgent] = useState<string | null>(null);
  const agentId =
    pickedAgent ?? (agents === null ? null : pickInitialAgent(agents, readLastAgent()));
  // 模型跟着 agent 走:换了 agent 就回到它的默认
  const [pickedModel, setPickedModel] = useState<{
    agentId: string;
    modelId: string | null;
  } | null>(null);
  const models = agents?.agents.find((agent) => agent.id === agentId)?.models ?? [];
  // 挑好的模型在设置里被去掉了就回到默认,别把一个已经不在列表里的 id 发出去
  const modelId =
    pickedModel !== null &&
    pickedModel.agentId === agentId &&
    models.some((model) => model.id === pickedModel.modelId)
      ? pickedModel.modelId
      : null;
  // 思考强度同理:换了模型或 agent 就回到默认;挑的档模型不再提供也不发出去
  const [pickedLevel, setPickedLevel] = useState<{
    agentId: string;
    modelId: string | null;
    level: string;
  } | null>(null);
  const selection = agentId === null ? null : { agentId, modelId };
  const thinkingLevel =
    pickedLevel !== null && pickedLevel.agentId === agentId && pickedLevel.modelId === modelId
      ? effectiveThinkingLevel(selectedModel(agents, selection), pickedLevel.level)
      : null;
  // 上下文大小也一样跟着 (agent, 模型)
  const [pickedContext, setPickedContext] = useState<{
    agentId: string;
    modelId: string | null;
    size: number | null;
  } | null>(null);
  const contextWindow =
    pickedContext !== null && pickedContext.agentId === agentId && pickedContext.modelId === modelId
      ? effectiveContextWindow(selectedModel(agents, selection), pickedContext.size)
      : null;
  const scratch = isScratchProject({ id: projectId });
  const project = state.shell.projects.find((candidate) => candidate.id === projectId);
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<ReadonlyArray<Command>>([]);
  const attempt = useRef<Attempt | null>(null);

  // 项目列表同步完才能判断项目是不是真的不存在("无项目"由服务端托管,第一次用之前不在列表里)
  const missing = !scratch && state.synced && project === undefined;
  useEffect(() => {
    if (missing) onGone();
  }, [missing, onGone]);

  async function run(current: Attempt) {
    setError(null);
    setUnconfirmed([]);
    try {
      if (scratch) await shell.openScratchProject();
      // 同一个 commandId 重发是幂等的:创建成功、消息没发出去时,重试不会建出第二个线程
      await connection.request("dispatchCommand", current.create);
      await connection.request("dispatchCommand", current.message);
      attempt.current = null;
      onCreated(current.threadId);
    } catch (reason) {
      if (reason instanceof ConnectionLost) setUnconfirmed([current.message]);
      else setError(errorText(reason));
    }
  }

  function send(text: string, attachments: ReadonlyArray<Attachment>) {
    const threadId = newId();
    void run(
      (attempt.current = {
        threadId,
        create: {
          type: "thread.create",
          commandId: newId(),
          threadId,
          projectId,
          title: worktree ? t("app.newWorktreeThread") : t("app.newThread"),
          ...(worktree ? { worktree: true } : {}),
          ...(agentId === null ? {} : { agentId }),
          ...(modelId === null ? {} : { modelId }),
          ...(thinkingLevel === null ? {} : { thinkingLevel }),
          ...(contextWindow === null ? {} : { contextWindow }),
        },
        message: {
          type: "message.dispatch",
          commandId: newId(),
          threadId,
          runId: newId(),
          itemId: newId(),
          text,
          ...(attachments.length === 0 ? {} : { attachments }),
        },
      }),
    );
  }

  return (
    <main className="thread" data-empty="">
      <ThreadHeader
        title={worktree ? t("app.newWorktreeThread") : t("app.newThread")}
        projectId={projectId}
        project={project}
        generating={false}
        titleError={undefined}
        titleActions={null}
        worktree={undefined}
        connection={connectionStatus}
        synced={state.synced}
        terminalOpen={null}
        onToggleTerminal={noop}
        onOpenBranchDiff={noop}
      />
      <div className="thread-body">
        <NewThreadHero
          projectId={projectId}
          project={project}
          worktree={worktree ? { branch: null } : undefined}
        />
        <div className="dock">
          <Composer
            activeRun={undefined}
            queuedRuns={[]}
            onCancelQueued={noop}
            unconfirmed={unconfirmed}
            commandError={error}
            disabled={!canWrite}
            disabledReason={t("thread.readOnly")}
            leading={
              <ProviderModelPicker
                agents={agents}
                value={selection}
                canManage={scopes.has("admin")}
                canFavorite={canWrite}
                onChange={(next) => {
                  setPickedAgent(next.agentId);
                  writeLastAgent(next.agentId);
                  setPickedModel(next);
                }}
                thinking={{
                  level: thinkingLevel,
                  onChange: (level) =>
                    agentId !== null && setPickedLevel({ agentId, modelId, level }),
                }}
                context={{
                  value: contextWindow,
                  onChange: (size) =>
                    agentId !== null && setPickedContext({ agentId, modelId, size }),
                }}
              />
            }
            images={{
              blocked: imagesBlocked(selectedModel(agents, selection)),
              reason: t("attach.blocked"),
            }}
            onSend={send}
            onStop={noop}
            onRetry={() => attempt.current !== null && void run(attempt.current)}
          />
        </div>
        <div className={emptyStyles.spacer} />
      </div>
    </main>
  );
}
