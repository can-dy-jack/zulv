import { ConnectionLost } from "@zulv/client-runtime/connection";
import {
  DEFAULT_RUNTIME_MODE,
  isScratchProject,
  isValidBranchName,
  SCRATCH_PROJECT_ID,
  type Attachment,
  type Command,
} from "@zulv/contracts";
import { useEffect, useRef, useState } from "react";
import { useAgents } from "../agents/agents.ts";
import { Composer } from "../composer/Composer.tsx";
import { NEW_THREAD_DRAFT_KEY } from "../composer/composerDrafts.ts";
import emptyStyles from "./EmptyState.module.css";
import { newId, useConnectionStatus, useScopes, useStore } from "../state/hooks.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { NewThreadHero } from "./NewThreadHero.tsx";
import { ProviderModelPicker } from "../agents/ProviderModelPicker.tsx";
import { RuntimeModePicker } from "../agents/RuntimeModePicker.tsx";
import { parsePlanCommand } from "../composer/planCommand.ts";
import { listCommands, useCommands } from "../commands/registry.ts";
import {
  readRemembered,
  rememberContext,
  rememberLevel,
  rememberPick,
  rememberRuntimeMode,
  resolveRemembered,
  writeRemembered,
  type RememberedSelection,
} from "../agents/lastSelection.ts";
import {
  effectiveSpeed,
  effectiveUltracode,
  imagesBlocked,
  selectedModel,
} from "../agents/modelInfo.ts";
import { connection, shell } from "../state/runtime.ts";
import { ThreadHeader } from "../thread/ThreadHeader.tsx";
import { parallelTitle } from "./parallel.ts";
import { useProjectBranches } from "./useProjectBranches.ts";
import { useReusableWorktrees } from "./useReusableWorktrees.ts";
import { HEAD_VALUE, WorkspaceBar, type WorkspaceMode } from "./WorkspaceBar.tsx";

interface NewThreadViewProps {
  readonly projectId: string;
  readonly worktree: boolean;
  /** 一开始就选中的已有 worktree(路径),比如从线程菜单"在此 worktree 中新建对话"进来。 */
  readonly reuse?: string | undefined;
  /** 项目不存在(地址过期,或项目已被移除):由路由决定回哪里。 */
  readonly onGone: () => void;
  /** 第一条消息发出、线程已经建好。 */
  readonly onCreated: (threadId: string) => void;
  /** 在欢迎区里换了项目:和新建对话框的 ↵ 一样,用该项目的默认工作区模式。 */
  readonly onProjectChange: (projectId: string, worktree: boolean) => void;
}

interface Attempt {
  readonly threadId: string;
  readonly create: Command;
  readonly message: Command;
}

const noop = () => {};

/** 和侧栏、命令面板是同一个"添加项目":同一个目录选择框,加完由 App 切到新项目。 */
const openAddProject = () =>
  listCommands()
    .find((command) => command.id === "add-project")
    ?.run();

/**
 * 还没有保存的新线程:只存在于页面里,发出第一条消息时才在服务端创建线程(再接着发消息)。
 * 没发消息就离开,不会留下任何线程、worktree 或目录。
 */
export function NewThreadView({
  projectId,
  worktree: initialWorktree,
  reuse: initialReuse,
  onGone,
  onCreated,
  onProjectChange,
}: NewThreadViewProps) {
  const { t } = useTranslation();
  const state = useStore(shell.store);
  const connectionStatus = useConnectionStatus();
  const scopes = useScopes();
  const canWrite = scopes.has("write");
  const agents = useAgents();
  // 默认用上次的选择:Provider、它上次用的模型、该模型上次的思考强度和上下文大小。
  // 在选择器里改了就记下来;被去掉或不能用的会回到默认(见 resolveRemembered)
  const [remembered, setRemembered] = useState(readRemembered);
  const remember = (next: RememberedSelection) => {
    setRemembered(next);
    writeRemembered(next);
  };
  const resolved = agents === null ? null : resolveRemembered(agents, remembered);
  const agentId = resolved?.agentId ?? null;
  const modelId = resolved?.modelId ?? null;
  const thinkingLevel = resolved?.thinkingLevel ?? null;
  const contextWindow = resolved?.contextWindow ?? null;
  const runtimeMode = resolved?.runtimeMode ?? DEFAULT_RUNTIME_MODE;
  const approvals =
    agents?.agents.find((agent) => agent.id === agentId)?.capabilities.approvals !== false;
  const smartApprove =
    agents?.agents.find((agent) => agent.id === agentId)?.capabilities.smartApprove === true;
  const selection = resolved === null ? null : { agentId: resolved.agentId, modelId };
  // Ultracode 很耗额度,和计划模式一样是一次性的意图:不记住上次的选择;换到不支持的模型就当没开
  const [ultracodeOn, setUltracodeOn] = useState(false);
  const ultracode = effectiveUltracode(selectedModel(agents, selection), ultracodeOn);
  // 更快的速度档也更耗额度:同样不记住;换到没有这一档的模型就当没选
  const [speedPick, setSpeedPick] = useState<string | null>(null);
  const speed = effectiveSpeed(selectedModel(agents, selection), speedPick);
  // 计划模式是一次性的意图:不记住上次的选择
  const [planMode, setPlanMode] = useState(false);
  const planUnsupported =
    agents?.agents.find((agent) => agent.id === agentId)?.capabilities.planMode === "none";
  const planOn = planMode && !planUnsupported;
  useCommands([
    {
      id: "toggle-plan-mode",
      title: planOn ? t("commands.exitPlanMode") : t("commands.enterPlanMode"),
      group: t("groups.thread"),
      enabled: canWrite && !planUnsupported,
      run: () => setPlanMode(!planOn),
    },
  ]);
  const scratch = isScratchProject({ id: projectId });
  const project = state.shell.projects.find((candidate) => candidate.id === projectId);
  // 项目目录 / 新 worktree / 已有 worktree:初始值来自路由(项目默认模式、⌘↵ 或线程菜单),之后在输入框下面的工作区条里随时切
  const [mode, setMode] = useState<WorkspaceMode>(
    initialReuse !== undefined ? "existing" : initialWorktree ? "worktree" : "local",
  );
  const [reusePath, setReusePath] = useState(initialReuse ?? "");
  const canChooseWorkspace = canWrite && !scratch && project?.isGit === true;
  const [opened, setOpened] = useState(false);
  const existing = useReusableWorktrees(
    projectId,
    canChooseWorkspace && (opened || initialReuse !== undefined),
  );
  const selected =
    mode === "existing" ? existing.items.find((item) => item.path === reusePath) : undefined;
  const reusing = selected !== undefined;
  const worktree = canChooseWorkspace && mode !== "local";
  const inheritedBase = selected?.inUse
    ? state.shell.threads.find(
        ({ thread }) => thread.worktree?.path === selected.path && thread.worktree.baseBranch,
      )?.thread.worktree?.baseBranch
    : undefined;
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<ReadonlyArray<Command>>([]);
  /** 还没发完的创建 + 消息(重试时接着发);`first` 是发完后要打开的线程。 */
  const attempt = useRef<{ readonly list: ReadonlyArray<Attempt>; readonly first: string } | null>(
    null,
  );
  // 并行试几个方案:同一个任务在 N 个独立的 worktree 里各做一遍(只有 worktree 模式)
  const [parallel, setParallel] = useState(1);
  const branches = useProjectBranches(projectId, canChooseWorkspace);
  // worktree 线程的基准分支和分支名(换项目就重来);没选过基准就跟着项目当前的分支
  const [chosenBase, setBaseBranch] = useState("");
  const currentBase = branches.list === null ? "" : (branches.list.current ?? HEAD_VALUE);
  const baseBranch = inheritedBase ?? (chosenBase || currentBase);
  const [branchName, setBranchName] = useState("");
  useEffect(() => {
    setBaseBranch("");
    setBranchName("");
    setParallel(1);
  }, [projectId]);
  const branchInvalid = mode === "worktree" && branchName !== "" && !isValidBranchName(branchName);

  // 项目列表同步完才能判断项目是不是真的不存在("无项目"由服务端托管,第一次用之前不在列表里)
  const missing = !scratch && state.synced && project === undefined;
  useEffect(() => {
    if (missing) onGone();
  }, [missing, onGone]);

  async function run(pending: { readonly list: ReadonlyArray<Attempt>; readonly first: string }) {
    setError(null);
    setUnconfirmed([]);
    let remaining = pending.list;
    try {
      if (scratch) await shell.openScratchProject();
      for (const current of pending.list) {
        // 同一个 commandId 重发是幂等的:创建成功、消息没发出去时,重试不会建出第二个线程
        await connection.request("dispatchCommand", current.create);
        await connection.request("dispatchCommand", current.message);
        remaining = remaining.slice(1);
        attempt.current = remaining.length === 0 ? null : { list: remaining, first: pending.first };
      }
      onCreated(pending.first);
    } catch (reason) {
      attempt.current = { list: remaining, first: pending.first };
      if (reason instanceof ConnectionLost) setUnconfirmed([remaining[0]!.message]);
      else setError(errorText(reason));
    }
  }

  function send(input: string, attachments: ReadonlyArray<Attachment>) {
    // `/plan` 开关计划模式;`/plan 说明` 开启计划并发出说明
    const plan = planUnsupported ? null : parsePlanCommand(input);
    if (plan === "" && attachments.length === 0) return setPlanMode(!planOn);
    const text = plan !== null && plan !== "" ? plan : input;
    const withPlan = planOn || (plan !== null && plan !== "");
    const count = mode === "worktree" && attachments.length === 0 ? parallel : 1;
    if (mode === "worktree" && parallel > 1 && attachments.length > 0)
      return setError(t("worktreeOptions.parallelNoAttachments"));
    const parallelGroup = count > 1 ? newId() : undefined;
    const list: Attempt[] = Array.from({ length: count }, (_, index) => {
      const threadId = newId();
      const name =
        mode !== "worktree" || branchName === ""
          ? ""
          : count > 1
            ? `${branchName}-${index + 1}`
            : branchName;
      return {
        threadId,
        create: {
          type: "thread.create",
          commandId: newId(),
          threadId,
          projectId,
          title:
            count > 1
              ? parallelTitle(text, index + 1, count)
              : worktree
                ? t("app.newWorktreeThread")
                : t("app.newThread"),
          ...(count > 1 ? { titleRenamed: true } : {}),
          ...(parallelGroup === undefined ? {} : { parallelGroup }),
          ...(worktree ? { worktree: true } : {}),
          ...(reusing ? { reuseWorktree: reusePath } : {}),
          ...(worktree && baseBranch !== "" && baseBranch !== HEAD_VALUE ? { baseBranch } : {}),
          ...(worktree && name !== "" ? { branchName: name } : {}),
          ...(agentId === null ? {} : { agentId }),
          ...(modelId === null ? {} : { modelId }),
          ...(thinkingLevel === null ? {} : { thinkingLevel }),
          ...(contextWindow === null ? {} : { contextWindow }),
          ...(ultracode ? { ultracode: true } : {}),
          ...(speed === null ? {} : { speed }),
          // 不会请求权限的 Provider(pi)没有模式可言:不带,线程当作默认
          ...(approvals ? { runtimeMode } : {}),
          ...(withPlan ? { planMode: true } : {}),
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
      };
    });
    void run((attempt.current = { list, first: list[0]!.threadId }));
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
        gitStatus={null}
        connection={connectionStatus}
        synced={state.synced}
        onOpenBranchDiff={noop}
      />
      <div className="thread-body">
        <NewThreadHero
          projectId={projectId}
          project={project}
          worktree={undefined}
          switcher={{
            projects: state.shell.projects,
            onChange: (next) =>
              next === null
                ? onProjectChange(SCRATCH_PROJECT_ID, false)
                : onProjectChange(next.id, next.isGit && next.defaultThreadMode === "worktree"),
            onAddProject: scopes.has("admin") ? openAddProject : undefined,
          }}
        />
        <div className="dock">
          <Composer
            draftKey={NEW_THREAD_DRAFT_KEY}
            activeRun={undefined}
            queuedRuns={[]}
            onCancelQueued={noop}
            unconfirmed={unconfirmed}
            commandError={error}
            disabled={!canWrite}
            disabledReason={t("thread.readOnly")}
            sendBlockedReason={
              branches.switching
                ? t("worktreeOptions.switching")
                : branchInvalid
                  ? t("worktreeOptions.invalid")
                  : mode === "existing" && (!reusing || !worktree)
                    ? t(existing.loading ? "common.loading" : "worktreeOptions.missing")
                    : worktree && !baseBranch
                      ? t("common.loading")
                      : undefined
            }
            leading={
              <>
                <ProviderModelPicker
                  agents={agents}
                  value={selection}
                  canManage={scopes.has("admin")}
                  canFavorite={canWrite}
                  onChange={(next) => remember(rememberPick(remembered, next))}
                  thinking={{
                    level: thinkingLevel,
                    onChange: (level) =>
                      selection !== null && remember(rememberLevel(remembered, selection, level)),
                  }}
                  ultracode={{ value: ultracode, onChange: setUltracodeOn }}
                  speed={{ value: speed, onChange: setSpeedPick }}
                  context={{
                    value: contextWindow,
                    onChange: (size) =>
                      selection !== null && remember(rememberContext(remembered, selection, size)),
                  }}
                />
                <RuntimeModePicker
                  value={runtimeMode}
                  unavailable={!approvals}
                  disabled={!canWrite}
                  smartApprove={smartApprove}
                  onChange={(mode) => remember(rememberRuntimeMode(remembered, mode))}
                />
              </>
            }
            attachments={{
              blocked:
                mode === "worktree" && parallel > 1
                  ? t("worktreeOptions.parallelNoAttachments")
                  : undefined,
              imagesBlocked: imagesBlocked(selectedModel(agents, selection))
                ? t("attach.blocked")
                : undefined,
            }}
            menus={{ agentId, projectId, plan: !planUnsupported }}
            plan={{ on: planOn, unsupported: planUnsupported, onChange: setPlanMode }}
            goal={{
              available:
                agents?.agents.find((agent) => agent.id === agentId)?.capabilities.goal === true,
              asksApproval: approvals && runtimeMode !== "full-access",
            }}
            onSend={send}
            onStop={noop}
            onRetry={() => attempt.current !== null && void run(attempt.current)}
          />
          <WorkspaceBar
            canChoose={canChooseWorkspace}
            mode={mode}
            onMode={setMode}
            existing={existing}
            onOpen={() => setOpened(true)}
            inherited={inheritedBase !== undefined}
            branches={branches}
            reusePath={reusePath}
            onReusePath={setReusePath}
            baseBranch={baseBranch}
            onBaseBranch={setBaseBranch}
            branchName={branchName}
            onBranchName={setBranchName}
            parallel={parallel}
            onParallel={setParallel}
          />
        </div>
        <div className={emptyStyles.spacer} />
      </div>
    </main>
  );
}
