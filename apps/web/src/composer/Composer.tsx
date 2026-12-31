import { loadDraft, rewindDraftKey, usePersistedDraft } from "./composerDrafts.ts";
import { patchFile, updateFiles, useComposerFiles } from "./composerFiles.ts";
import {
  expandOne,
  expandPastes,
  insertToken,
  lineCount,
  livePastes,
  nextPasteId,
  pastePreview,
  removeTokenAt,
  shouldCollapse,
  type Paste,
} from "./pastedText.ts";
import { isMessageTooLong } from "./messageLimit.ts";
import { appendToDraft, useComposerInsert } from "./composerInsert.ts";
import {
  isCompactRun,
  MAX_ATTACHMENTS,
  MAX_IMAGES,
  type Attachment,
  type Command,
  type Run,
} from "@zulv/contracts";
import {
  CircleAlert,
  ClipboardPaste,
  CornerDownRight,
  LoaderCircle,
  Pencil,
  Slash,
  Square,
  TriangleAlert,
  X,
  Target,
} from "lucide-react";
import ArrowUp from "kubai-icons-react/line/icons/arrow-up";
import AtSign from "kubai-icons-react/line/icons/at-sign";
import ListChecks from "kubai-icons-react/line/icons/list-checks";
import Paperclip from "kubai-icons-react/line/icons/paperclip";
import Plus from "kubai-icons-react/line/icons/plus";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  type ClipboardEvent,
  type DragEvent,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { listCommands, useCommands } from "../commands/registry.ts";
import { isMacPlatform } from "../commands/shortcuts.ts";
import { useTranslation } from "../i18n/index.ts";
import { PromptLibraryPopover } from "../prompts/PromptLibraryPopover.tsx";
import { insertPromptAtCursor } from "../prompts/promptLibrary.ts";
import { AttachmentThumbs } from "./AttachmentThumbs.tsx";
import { FileTypeIcon } from "./FileTypeIcon.tsx";
import { QueuedMessageEditor, type QueuedDraft } from "./QueuedMessageEditor.tsx";
import { formatFileSize, isImageFile, pickFiles, readPreview, uploadFile } from "./attachments.ts";
import { isSendKeyEvent, sendKeyLabel, useSendKey } from "./sendKey.ts";
import { altSendLabel, isAltSendEvent, shouldSteer, useBusySend } from "./busySend.ts";
import {
  ComposerMenu,
  isMentionItem,
  menuOptionId,
  type ComposerMenuItem,
} from "./ComposerMenu.tsx";
import {
  activeMenuItemId,
  insertComposerTrigger,
  replaceComposerTrigger,
} from "./composerTrigger.ts";
import { mentionItems, mentionText } from "./fileMentions.ts";
import { buildSlashItems } from "./slashCommands.ts";
import { stepPromptHistory, type PromptHistoryEntry } from "./promptHistory.ts";
import { useComposerTrigger } from "./useComposerTrigger.ts";
import { useSlashCommands } from "./useSlashCommands.ts";
import { useWorkspaceFiles } from "./useWorkspaceFiles.ts";
import styles from "./Composer.module.css";
import { Button } from "../ui/Button.tsx";
import { Menu, type MenuItem } from "../ui/Menu.tsx";
import { goalMessage } from "./goalCommand.ts";
import { ModeChip } from "./ModeChip.tsx";
import { IconSwap } from "../ui/Motion.tsx";
import { useThreadViewPrefs } from "../thread/threadViewPrefs.ts";
import { PandaMascot } from "./mascot/PandaMascot.tsx";
import type { MascotAgentActivity } from "./mascot/pandaModel.ts";

/** 回退到某条消息重新开始:消息放回输入框,发送时才真正回退(之后的回合丢弃);模型、思考强度照常在底栏改。 */
export interface ComposerRewinding {
  /**
   * 每次开始回退换一个:输入框换到 `rewindDraftKey(draftKey, nonce)` 这份草稿
   * (开始时由调用方把那条消息放进去)。
   */
  readonly nonce: string;
  /** 输入框顶部的说明(丢几轮、要不要还原文件)。 */
  readonly banner: ReactNode;
  readonly onCancel: () => void;
  readonly onSend: (text: string, attachments: ReadonlyArray<Attachment>) => void;
  readonly onSendInNewThread:
    | ((text: string, attachments: ReadonlyArray<Attachment>) => void)
    | null;
}

interface ComposerProps {
  readonly activeRun: Run | undefined;
  /** 排队中的消息(按先后顺序),轮到时自动开始。 */
  readonly queuedRuns: ReadonlyArray<Run>;
  readonly onCancelQueued: (run: Run) => void;
  /** 改一条排队中的消息(位置不变);不传就不能编辑。 */
  readonly onEditQueued?: (run: Run, edited: QueuedDraft) => void;
  /** 把一条排队中的消息插进正在进行的这一轮;不传就没有这个按钮。 */
  readonly onSteerQueued?: (run: Run) => void;
  readonly unconfirmed: ReadonlyArray<Command>;
  readonly commandError: string | null;
  readonly disabled: boolean;
  readonly disabledReason?: string;
  /** 工作区还未就绪时仍可编辑草稿，只阻止发送。 */
  readonly sendBlockedReason?: string | undefined;
  /** 草稿的存放位置(`composerDrafts.ts`):文字和附件切线程、刷新后还在。 */
  readonly draftKey: string;
  /** `steer`:回合进行中,要插进这一轮(而不是排队)。 */
  readonly onSend: (
    text: string,
    attachments: ReadonlyArray<Attachment>,
    options?: { readonly steer: boolean },
  ) => void;
  /**
   * 能不能带附件:不传就没有附件功能。`blocked` 是整个附件功能暂不可用的原因(例如并行方案);
   * `imagesBlocked` 是当前模型确定不收图片的原因(只拦图片,文件只给路径、照收)。都给用户看。
   */
  readonly attachments?: {
    readonly blocked?: string | undefined;
    readonly imagesBlocked?: string | undefined;
  };
  readonly onStop: (run: Run) => void;
  readonly onRetry: (commandId: string) => void;
  /** 底栏左边的控件(agent 选择 / 标签),排在快捷键提示前面。 */
  readonly leading?: ReactNode;
  /** 底栏右边、发送提示前面的控件(上下文用量)。 */
  readonly trailing?: ReactNode;
  /**
   * 光标处敲 `/xxx`、`@xxx` 时弹出的抽屉要用的上下文。`/`:zulv 的 `/model`、`/compact`,加上这个 agent
   * 在这个项目里的命令(`agentId` 为 null 时只有 zulv 的);`@`:线程工作目录(没有线程就是项目目录)里的
   * 文件和文件夹。不传就两个都没有。
   */
  readonly menus?: {
    readonly agentId: string | null;
    readonly projectId: string;
    readonly threadId?: string;
    /** 线程此刻能压缩:列出 `/compact`(发送时由线程页解析)。 */
    readonly compact?: boolean;
    /** 列出 `/plan`(发送时由页面解析)。 */
    readonly plan?: boolean;
  };
  /**
   * 计划模式:"+" 菜单里的开关;开着时底栏有"计划模式"标签(图标悬停变 ×,点了关掉),
   * 占位文字换成计划的说法。不传就没有。
   */
  readonly rewinding?: ComposerRewinding | null;
  /** agent 预测的下一条消息:输入框为空时当作占位文字,Tab 或 → 填进输入框(不发送)。 */
  readonly suggestion?: string | undefined;
  /** 输入框为空时按 ↑ 召回发过的消息(从旧到新),按键时才取。不传就没有。 */
  readonly history?: () => ReadonlyArray<PromptHistoryEntry>;
  /**
   * 目标模式:agent 的命令列表(和 `/` 菜单同一份)里有 `goal` 时,"+" 菜单多一项"目标"。选了之后下一条消息
   * 作为目标发出(补上 `/goal `),发完就关。`asksApproval`:当前权限模式下可能停下等审批,标签旁提醒一句。
   */
  readonly goal?: { readonly asksApproval: boolean };
  readonly plan?: {
    readonly on: boolean;
    /** 这个 Provider 确定没有计划模式:菜单项置灰。 */
    readonly unsupported: boolean;
    readonly onChange: (on: boolean) => void;
  };
  /** 右上角熊猫吉祥物的业务状态(不传时默认空闲)。 */
  readonly mascot?: {
    readonly activity: MascotAgentActivity;
    /** 输入框上方有审批/提问卡片等浮层时平滑让路。 */
    readonly ducked?: boolean;
  };
}

const MAX_HEIGHT = 220;
/** `/model` 打开的就是这条命令(模型选择器自己注册的)。 */
const MODEL_PICKER_COMMAND = "toggle-model-picker";

export function Composer({
  activeRun,
  queuedRuns,
  onCancelQueued,
  onEditQueued,
  onSteerQueued,
  unconfirmed,
  commandError,
  disabled,
  disabledReason,
  sendBlockedReason,
  draftKey,
  onSend,
  onStop,
  onRetry,
  leading,
  trailing,
  attachments: attachGate,
  menus,
  plan,
  goal: goalGate,
  rewinding = null,
  suggestion,
  history,
  mascot,
}: ComposerProps) {
  const { t } = useTranslation();
  const sendKey = useSendKey();
  const busySend = useBusySend();
  const { mascot: showMascot, mascotSpot } = useThreadViewPrefs();
  const [typing, setTyping] = useState(false);
  const typingTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(typingTimer.current), []);
  const markTyping = () => {
    setTyping(true);
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => setTyping(false), 1600);
  };
  // 回退期间换一份草稿,原来的文字和附件原样留着
  const slot = rewinding === null ? draftKey : rewindDraftKey(draftKey, rewinding.nonce);
  const [content, setContent] = useState(() => ({ slot, ...loadDraft(slot) }));
  if (content.slot !== slot) setContent({ slot, ...loadDraft(slot) });
  // 长粘贴收成草稿里的占位符,原文在 pastes 里,发送时换回去(见 pastedText.ts)
  const { text: draft, pastes } = content;
  const setDraft = (next: string | ((current: string) => string)) =>
    setContent((current) => ({
      ...current,
      text: typeof next === "function" ? next(current.text) : next,
    }));
  const setPastes = (
    next: ReadonlyArray<Paste> | ((current: ReadonlyArray<Paste>) => ReadonlyArray<Paste>),
  ) =>
    setContent((current) => ({
      ...current,
      pastes: typeof next === "function" ? next(current.pastes) : next,
    }));
  usePersistedDraft(content.slot, draft, pastes, content.goal);
  const composerTrigger = useComposerTrigger();
  // 翻到的那条历史消息;草稿还和它一字不差才算"正在翻",改了字就自然退出
  const recalled = useRef<(PromptHistoryEntry & { readonly slot: string }) | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const images = useComposerFiles(slot);
  const [imageError, setImageError] = useState<string | null>(null);
  // 正在原地编辑的排队消息:草稿放在这里,这条消息开始了(或被取消)时还能把改过的文字救回输入框
  const [editing, setEditing] = useState<
    (QueuedDraft & { readonly runId: string; readonly original: string }) | null
  >(null);
  const [queueNotice, setQueueNotice] = useState<string | null>(null);
  const editingGone = editing !== null && !queuedRuns.some((run) => run.id === editing.runId);
  useEffect(() => {
    if (!editingGone || editing === null) return;
    setEditing(null);
    if (editing.text.trim() === "" || editing.text === editing.original) return;
    setDraft((current) => appendToDraft(current, editing.text));
    setQueueNotice(t("composer.queuedLeftWhileEditing"));
  }, [editingGone, editing, t]);
  const rewindNonce = rewinding?.nonce;
  const shownNonce = useRef(rewindNonce);
  useEffect(() => {
    if (shownNonce.current === rewindNonce) return;
    shownNonce.current = rewindNonce;
    setImageError(null);
    if (rewindNonce === undefined) return composerTrigger.reset("", 0);
    composerTrigger.reset(draft, draft.length);
    placeCaret();
    // 只在开始 / 结束回退时跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rewindNonce]);
  useComposerInsert((text, files) => {
    if (disabled) return;
    if (text !== "") setDraft((current) => appendToDraft(current, text));
    if (files.length > 0) addFiles(files);
    composerTrigger.close();
    placeCaret();
  });
  // `/` 和 `@`:光标处的触发词弹出抽屉。`/model` 哪里都能用,`/compact` 和 agent 的命令只在
  // 消息开头(agent 只认开头的),所以只在开头时才去取 agent 的命令;`@` 搜工作目录里的文件和文件夹
  const menuId = useId();
  const trigger = menus === undefined || disabled ? null : composerTrigger.trigger;
  const [addOpen, setAddOpen] = useState(false);
  // "+" 菜单开着、或草稿要当目标发时也要列表;不提前读,读它可能要开一个临时会话
  const agentSlash = useSlashCommands(
    menus?.agentId == null
      ? null
      : {
          agentId: menus.agentId,
          projectId: menus.projectId,
          ...(menus.threadId === undefined ? {} : { threadId: menus.threadId }),
        },
    (trigger?.kind === "slash" && trigger.rangeStart === 0) ||
      (goalGate !== undefined && !disabled && (addOpen || content.goal)),
  );
  const listsGoal = agentSlash.commands.some((command) => command.name === "goal");
  // 目标开关跟着草稿走:切走再回来,写好的目标不会被当成普通消息发出去。列表还没读到时信开关
  const goalOn =
    content.goal && goalGate !== undefined && plan?.on !== true && (listsGoal || !agentSlash.known);
  const setGoal = (goal: boolean) => setContent((current) => ({ ...current, goal }));
  const files = useWorkspaceFiles(
    menus === undefined
      ? null
      : {
          projectId: menus.projectId,
          ...(menus.threadId === undefined ? {} : { threadId: menus.threadId }),
        },
    trigger?.kind === "mention" ? trigger.query : "",
    trigger?.kind === "mention",
  );
  const [menuHighlight, setMenuHighlight] = useState<{ id: string; query: string } | null>(null);
  const [promptsOpen, setPromptsOpen] = useState(false);
  // 打开提示词浮层前记下输入框光标位置，选中后插入到原位置
  const promptSelection = useRef<{ readonly start: number; readonly end: number } | null>(null);
  // "+" 菜单里点了 `@` / `/`:菜单关掉时别把焦点还给加号,放回输入框的光标位置
  const pendingCaret = useRef<number | null>(null);

  function handlePromptsOpenChange(next: boolean) {
    if (next) {
      if (disabled) return;
      const element = textarea.current;
      const start = element?.selectionStart ?? draft.length;
      const end = element?.selectionEnd ?? start;
      promptSelection.current = { start, end };
      composerTrigger.close();
    }
    setPromptsOpen(next);
  }

  function insertPrompt(content: string) {
    const element = textarea.current;
    const start = promptSelection.current?.start ?? element?.selectionStart ?? draft.length;
    const end = promptSelection.current?.end ?? element?.selectionEnd ?? start;
    promptSelection.current = null;
    const next = insertPromptAtCursor(draft, start, end, content);
    pendingCaret.current = next.cursor;
    setDraft(next.text);
    composerTrigger.close();
  }

  useCommands([
    {
      id: "toggle-prompt-library",
      title: t("shortcuts.toggle-prompt-library"),
      group: t("groups.thread"),
      enabled: !disabled,
      run: () => handlePromptsOpenChange(!promptsOpen),
    },
  ]);
  const menuItems: ReadonlyArray<ComposerMenuItem> =
    trigger === null
      ? []
      : trigger.kind === "mention"
        ? mentionItems(files.entries)
        : buildSlashItems({
            trigger,
            draft,
            model: listCommands().some((command) => command.id === MODEL_PICKER_COMMAND),
            compact: menus?.compact === true && images.length === 0,
            plan: menus?.plan === true,
            agent: agentSlash.commands,
            labels: {
              model: t("composer.slash.model"),
              compact: t("composer.slash.compact"),
              plan: t("composer.slash.plan"),
              agentCommand: t("composer.slash.agentCommand"),
            },
          });
  const menuQuery = trigger === null ? "" : `${trigger.kind}:${trigger.query}`;
  const menuActiveId =
    trigger === null
      ? null
      : activeMenuItemId({ items: menuItems, highlighted: menuHighlight, query: menuQuery });
  const empty = draft.trim() === "";
  const attachBlocked = attachGate?.blocked;
  const imagesBlocked = attachGate?.imagesBlocked;
  const imagesPending = images.some((image) => image.status !== "ready");
  // codex 解析命令时只看文字,图片会被静默丢掉
  const goalImages = goalOn && images.some((image) => image.image);
  // 按展开后的整条算:收起的长粘贴也在内
  const tooLong = useMemo(
    () => isMessageTooLong(expandPastes(draft, pastes).trim()),
    [draft, pastes],
  );
  const sendBlocked =
    goalImages ||
    tooLong ||
    sendBlockedReason !== undefined ||
    (images.length > 0 && attachBlocked !== undefined) ||
    (imagesBlocked !== undefined && images.some((image) => image.image)) ||
    imagesPending;
  const attachmentsFull = images.length >= MAX_ATTACHMENTS;
  const addItems: ReadonlyArray<MenuItem> = [
    ...(attachGate === undefined
      ? []
      : [
          {
            label: t("attach.add"),
            icon: <Paperclip size={14} strokeWidth={1.75} trigger="auto" />,
            disabled: attachBlocked !== undefined || attachmentsFull,
            ...(attachBlocked !== undefined
              ? { description: attachBlocked }
              : attachmentsFull
                ? { description: t("attach.reject.count", { count: MAX_ATTACHMENTS }) }
                : {}),
            onSelect: () => fileInput.current?.click(),
          },
        ]),
    ...(menus === undefined
      ? []
      : [
          {
            label: t("composer.addMention"),
            icon: <AtSign size={14} strokeWidth={1.75} trigger="auto" />,
            description: t("composer.addMentionDescription"),
            onSelect: () => insertTrigger("mention"),
          },
          {
            label: t("composer.addSlash"),
            icon: <Slash size={14} strokeWidth={1.75} aria-hidden />,
            description: t("composer.addSlashDescription"),
            onSelect: () => insertTrigger("slash"),
          },
        ]),
    ...(plan === undefined
      ? []
      : [
          {
            label: t("plan.mode"),
            icon: <ListChecks size={14} strokeWidth={1.75} trigger="auto" />,
            // 已经开着(比如刚换了不支持的 Provider)时仍可点,让用户能关掉
            description:
              plan.unsupported && !plan.on ? t("plan.unsupported") : t("plan.description"),
            disabled: plan.unsupported && !plan.on,
            checked: plan.on,
            onSelect: () => {
              if (!plan.on) setGoal(false);
              plan.onChange(!plan.on);
            },
          },
        ]),
    // 放最后:命令列表读到得晚,插在中间会把别的项顶下去
    ...(goalGate === undefined || !listsGoal
      ? []
      : [
          {
            label: t("goal.mode"),
            icon: <Target size={14} strokeWidth={1.75} aria-hidden />,
            description: t("goal.description"),
            checked: goalOn,
            onSelect: () => {
              // 计划模式只做计划,和要一直做到完成的目标不能同时开
              if (!goalOn && plan?.on === true) plan.onChange(false);
              setGoal(!goalOn);
              pendingCaret.current = draft.length;
            },
          },
        ]),
  ];
  // 运行中且输入为空时原位切为停止按钮;输入内容后切回排队发送
  const showStop = activeRun !== undefined && empty;
  const mac = isMacPlatform();
  const sendHint = sendKeyLabel(sendKey, mac, draft);
  // 回合接得住插话:默认的方式按偏好,另一种用 ⌘⇧↵
  // 目标只排队:codex 把插话里的 `/goal` 当普通文字
  const steerable = !goalOn && activeRun?.steerable === true && !activeRun.stopRequested;
  const steerByDefault = shouldSteer({
    busy: activeRun !== undefined,
    steerable,
    preference: busySend,
    alt: false,
  });
  const steerTitle = t("composer.steerSendTitle");
  const queueTitle = t("composer.queueSendTitle");
  const sendTitle =
    activeRun === undefined
      ? `${t("composer.send")} (${sendHint})`
      : !steerable
        ? `${queueTitle} (${sendHint})`
        : `${steerByDefault ? steerTitle : queueTitle} (${sendHint}) · ${steerByDefault ? queueTitle : steerTitle} (${altSendLabel(mac)})`;
  // 回合进行中:占位文字说清回车是插话还是排队,以及另一种方式的按键
  const busyPlaceholder =
    activeRun === undefined
      ? undefined
      : !steerable
        ? t("composer.placeholderBusyQueueOnly")
        : t(steerByDefault ? "composer.placeholderBusySteer" : "composer.placeholderBusyQueue", {
            send: sendHint,
            alt: altSendLabel(mac),
          });
  const actionIconId = showStop ? (activeRun.stopRequested ? "stopping" : "stop") : "send";

  // 输入框随内容长高,到上限后内部滚动
  useLayoutEffect(() => {
    const element = textarea.current;
    if (element === null) return;
    element.style.height = "auto";
    const next = Math.min(element.scrollHeight, MAX_HEIGHT);
    element.style.height = `${next}px`;
    element.style.overflowY = element.scrollHeight > MAX_HEIGHT ? "auto" : "hidden";
  }, [draft]);

  function submit(event?: FormEvent, alt = false) {
    event?.preventDefault();
    send(
      expandPastes(draft, pastes).trim(),
      shouldSteer({ busy: activeRun !== undefined, steerable, preference: busySend, alt }),
    );
  }

  /** 目标开着时补上 `/goal `;发出的是目标就把开关关掉。 */
  function asGoal(text: string): string {
    if (!goalOn) return text;
    const message = goalMessage(text);
    if (message.isGoal) setGoal(false);
    return message.text;
  }

  function send(input: string, steer: boolean) {
    if (input === "" || sendBlocked) return;
    const text = asGoal(input);
    const attachments = images.flatMap((image) =>
      image.attachment === undefined ? [] : [image.attachment],
    );
    if (rewinding === null) onSend(text, attachments, { steer });
    else rewinding.onSend(text, attachments);
    setDraft("");
    setPastes([]);
    composerTrigger.reset("", 0);
    updateFiles(slot, () => []);
    setImageError(null);
    setQueueNotice(null);
  }

  function sendInNewThread() {
    const text = expandPastes(draft, pastes).trim();
    if (rewinding?.onSendInNewThread == null || text === "" || sendBlocked) return;
    rewinding.onSendInNewThread(
      asGoal(text),
      images.flatMap((image) => (image.attachment === undefined ? [] : [image.attachment])),
    );
  }

  function startEditing(run: Run) {
    setQueueNotice(null);
    setEditing({
      runId: run.id,
      original: run.queuedText ?? "",
      text: run.queuedText ?? "",
      attachments: run.queuedAttachments ?? [],
    });
  }

  function saveEditing(run: Run) {
    if (editing === null || editing.text.trim() === "") return;
    onEditQueued?.(run, { text: editing.text.trim(), attachments: editing.attachments });
    setEditing(null);
    requestAnimationFrame(() => textarea.current?.focus());
  }

  function cancelEditing() {
    setEditing(null);
    requestAnimationFrame(() => textarea.current?.focus());
  }

  function addFiles(files: ReadonlyArray<File>) {
    if (attachGate === undefined || disabled) return;
    if (attachGate.blocked !== undefined) return setImageError(attachGate.blocked);
    const { accepted, rejected } = pickFiles(files, {
      room: MAX_ATTACHMENTS - images.length,
      imageRoom: MAX_IMAGES - images.filter((image) => image.image).length,
      imagesBlocked: attachGate.imagesBlocked !== undefined,
    });
    setImageError(
      rejected === null
        ? null
        : rejected === "blocked"
          ? (attachGate.imagesBlocked ?? null)
          : rejected === "count"
            ? t("attach.reject.count", { count: MAX_ATTACHMENTS })
            : rejected === "imageCount"
              ? t("attach.reject.imageCount", { count: MAX_IMAGES })
              : t(`attach.reject.${rejected}`),
    );
    for (const file of accepted) {
      const key = crypto.randomUUID();
      const image = isImageFile(file);
      updateFiles(slot, (current) => [
        ...current,
        {
          key,
          name: file.name || (image ? "image" : "file"),
          image,
          size: file.size,
          preview: null,
          status: "uploading",
        },
      ]);
      if (image)
        void readPreview(file).then(
          (preview) => patchFile(slot, key, { preview }),
          () => {},
        );
      uploadFile(file).then(
        (attachment) => patchFile(slot, key, { status: "ready", attachment }),
        () => patchFile(slot, key, { status: "failed" }),
      );
    }
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.files);
    if (files.length > 0) {
      event.preventDefault();
      addFiles(files);
      return;
    }
    // 长文本(报错日志之类)不直接铺满输入框,收成一个占位符
    const text = event.clipboardData.getData("text/plain");
    if (disabled || !shouldCollapse(text)) return;
    event.preventDefault();
    const id = nextPasteId(pastes);
    const token = t("composer.paste.token", { id, count: lineCount(text) });
    const element = event.currentTarget;
    const next = insertToken(draft, element.selectionStart, element.selectionEnd, token);
    setPastes((current) => [...current, { id, token, text }]);
    setDraft(next.text);
    composerTrigger.reset(next.text, next.cursor);
    placeCaret(next.cursor);
  }

  function expandPaste(paste: Paste) {
    const next = expandOne(draft, paste, textarea.current?.selectionStart ?? draft.length);
    setPastes((current) => current.filter((candidate) => candidate.id !== paste.id));
    setDraft(next.text);
    composerTrigger.reset(next.text, next.cursor);
    placeCaret(next.cursor);
  }

  function onDragOver(event: DragEvent<HTMLDivElement>) {
    if (attachGate !== undefined && !disabled && event.dataTransfer.types.includes("Files"))
      event.preventDefault();
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    if (attachGate === undefined || disabled) return;
    event.preventDefault();
    addFiles(Array.from(event.dataTransfer.files));
  }

  /** 聚焦并把光标放到 `position`(默认末尾);等这次渲染把草稿写进去之后再放。 */
  function placeCaret(position?: number) {
    requestAnimationFrame(() => {
      const element = textarea.current;
      if (element === null) return;
      element.focus();
      const at = position ?? element.value.length;
      element.setSelectionRange(at, at);
    });
  }

  /**
   * 选中一项:`/model` 去掉这个词、打开模型选择;`/compact` 和 agent 的命令把这个词换成
   * `/name `,写完再发;文件 / 文件夹换成 `@相对路径 `。
   */
  function selectMenuItem(item: ComposerMenuItem) {
    if (trigger === null) return;
    const replacement = isMentionItem(item)
      ? mentionText(item)
      : item.kind === "model"
        ? ""
        : `/${item.name} `;
    const next = replaceComposerTrigger(draft, trigger, replacement);
    setDraft(next.text);
    setMenuHighlight(null);
    composerTrigger.reset(next.text, next.cursor);
    if (isMentionItem(item) || item.kind !== "model") return placeCaret(next.cursor);
    listCommands()
      .find((command) => command.id === MODEL_PICKER_COMMAND)
      ?.run();
  }

  /**
   * "+" 菜单里的 `@` / `/`:在光标处插入符号并聚焦输入框,让它正好是光标前那个词的开头,
   * 这样 `composerTrigger.reset` 就会弹出对应抽屉(前一个字符不是空白时先补一个空格)。
   */
  function insertTrigger(kind: "slash" | "mention") {
    const element = textarea.current;
    const start = element?.selectionStart ?? draft.length;
    const end = element?.selectionEnd ?? start;
    const next = insertComposerTrigger(draft, start, end, kind);
    pendingCaret.current = next.cursor;
    setDraft(next.text);
    setMenuHighlight(null);
    composerTrigger.reset(next.text, next.cursor);
  }

  /** 抽屉开着时的按键:↑↓ 移动,回车 / Tab 选中,Esc 收起这个词;处理了返回 true。 */
  function onMenuKey(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (trigger === null || event.nativeEvent.isComposing) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      composerTrigger.dismiss();
      return true;
    }
    if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false;
    const count = menuItems.length;
    const index = menuItems.findIndex((item) => item.id === menuActiveId);
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && count > 0) {
      const step = event.key === "ArrowDown" ? 1 : -1;
      const from = index === -1 ? (step === 1 ? -1 : 0) : index;
      setMenuHighlight({ id: menuItems[(from + step + count) % count]!.id, query: menuQuery });
    } else if ((event.key === "Enter" || event.key === "Tab") && index !== -1)
      selectMenuItem(menuItems[index]!);
    else return false;
    event.preventDefault();
    return true;
  }

  /** 退格 / Delete 碰到占位符整块删掉;处理了返回 true。 */
  function onTokenKey(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (event.key !== "Backspace" && event.key !== "Delete") return false;
    if (event.nativeEvent.isComposing || event.shiftKey || event.altKey) return false;
    if (event.metaKey || event.ctrlKey) return false;
    const element = event.currentTarget;
    if (element.selectionStart !== element.selectionEnd) return false;
    const removed = removeTokenAt(
      draft,
      pastes,
      element.selectionStart,
      event.key === "Backspace" ? "backward" : "forward",
    );
    if (removed === null) return false;
    event.preventDefault();
    setDraft(removed.text);
    composerTrigger.reset(removed.text, removed.cursor);
    placeCaret(removed.cursor);
    return true;
  }

  const shownSuggestion =
    suggestion !== undefined &&
    draft === "" &&
    !disabled &&
    rewinding === null &&
    editing === null &&
    images.length === 0
      ? suggestion
      : null;

  /**
   * ↑↓ 翻发过的消息:空框按 ↑ 进入;翻的时候光标要在全文末尾或开头,挪到中间就照常移动光标。
   * 处理了返回 true。
   */
  function onHistoryKey(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (history === undefined || (event.key !== "ArrowUp" && event.key !== "ArrowDown"))
      return false;
    if (event.nativeEvent.isComposing || event.shiftKey || event.altKey) return false;
    if (event.metaKey || event.ctrlKey) return false;
    const current = recalled.current;
    const browsing = current?.slot === slot && current.text === draft;
    if (!browsing && draft !== "") return false;
    const element = event.currentTarget;
    const { selectionStart, selectionEnd } = element;
    if (
      selectionStart !== selectionEnd ||
      (selectionStart !== 0 && selectionStart !== draft.length)
    )
      return false;
    const next = stepPromptHistory(
      history(),
      browsing ? current.id : null,
      event.key === "ArrowUp" ? "older" : "newer",
    );
    if (next === null) return false;
    event.preventDefault();
    const text = next === "end" ? "" : next.text;
    recalled.current = next === "end" ? null : { ...next, slot };
    setContent((current) => ({ ...current, text, pastes: [] }));
    // 只收起不重新判断:召回的 `/xxx`、`@xxx` 弹出抽屉的话,下一次 ↑ 就被它截走了
    composerTrigger.close();
    requestAnimationFrame(() => {
      element.setSelectionRange(text.length, text.length);
      element.scrollTop = element.scrollHeight;
    });
    return true;
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (onMenuKey(event) || onTokenKey(event) || onHistoryKey(event)) return;
    if (
      shownSuggestion !== null &&
      (event.key === "Tab" || event.key === "ArrowRight") &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      setDraft(shownSuggestion);
      composerTrigger.reset(shownSuggestion, shownSuggestion.length);
      placeCaret(shownSuggestion.length);
      return;
    }
    if (event.key === "Escape" && rewinding !== null) {
      event.preventDefault();
      return rewinding.onCancel();
    }
    if (isSendKeyEvent(event.nativeEvent, sendKey, mac, draft)) {
      event.preventDefault();
      submit();
    } else if (isAltSendEvent(event.nativeEvent, mac)) {
      event.preventDefault();
      submit(undefined, true);
    }
  }

  // 点击输入框容器的留白区域时自动聚焦文本域(避开按钮和排队区)
  function onBoxClick(event: MouseEvent<HTMLDivElement>) {
    if (disabled) return;
    const target = event.target;
    // 弹层(模型选择等)是 portal:React 事件会冒泡到这里,但它不在输入框的 DOM 里,别抢它的焦点
    // (抢了焦点 Radix 就当作点到了外面,把弹层关掉)
    if (!(target instanceof Node) || !event.currentTarget.contains(target)) return;
    if (
      target instanceof Element &&
      target.closest(
        'button, a, input, select, textarea, [role="button"], [data-composer-queue], [data-composer-mascot]',
      ) !== null
    )
      return;
    if (window.getSelection()?.toString() !== "") return;
    textarea.current?.focus();
  }

  return (
    <form className={styles.root} onSubmit={submit}>
      {unconfirmed.map((command) => (
        <div key={command.commandId} className={styles.notice} role="status">
          <TriangleAlert size={14} strokeWidth={1.75} className={styles.noticeIcon} aria-hidden />
          <span className={styles.noticeText}>{t("composer.unconfirmed")}</span>
          <Button size="xs" onClick={() => onRetry(command.commandId)}>
            {t("common.retry")}
          </Button>
        </div>
      ))}
      {commandError !== null && (
        <div className={styles.error} role="alert">
          <CircleAlert size={14} strokeWidth={1.75} className={styles.errorIcon} aria-hidden />
          <span className={styles.errorText}>{commandError}</span>
        </div>
      )}
      {queueNotice !== null && (
        <div className={styles.notice} role="status" data-queue-notice>
          <TriangleAlert size={14} strokeWidth={1.75} className={styles.noticeIcon} aria-hidden />
          <span className={styles.noticeText}>{queueNotice}</span>
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={() => setQueueNotice(null)}
          >
            <X size={13} strokeWidth={1.75} aria-hidden />
          </Button>
        </div>
      )}
      {imageError !== null && (
        <div className={styles.error} role="alert" data-attach-error>
          <CircleAlert size={14} strokeWidth={1.75} className={styles.errorIcon} aria-hidden />
          <span className={styles.errorText}>{imageError}</span>
        </div>
      )}
      {tooLong && (
        <div className={styles.error} role="alert" data-too-long>
          <CircleAlert size={14} strokeWidth={1.75} className={styles.errorIcon} aria-hidden />
          <span className={styles.errorText}>{t("composer.tooLong")}</span>
        </div>
      )}
      <div className={styles.boxWrap} data-mascot-ledge>
        {showMascot && mascotSpot.kind === "composer" && (
          <PandaMascot
            spot={mascotSpot}
            activity={mascot?.activity ?? (commandError !== null ? "error" : "idle")}
            ducked={
              trigger !== null ||
              mascot?.ducked === true ||
              unconfirmed.length > 0 ||
              commandError !== null ||
              queueNotice !== null ||
              imageError !== null ||
              tooLong
            }
            typing={typing}
          />
        )}
        {trigger !== null && (
          <ComposerMenu
            id={menuId}
            kind={trigger.kind}
            items={menuItems}
            activeId={menuActiveId}
            loading={trigger.kind === "mention" ? files.loading : agentSlash.loading}
            grouped={trigger.kind === "slash" && trigger.query.trim().replace(/^\/+/, "") === ""}
            onHighlight={(id) => setMenuHighlight({ id, query: menuQuery })}
            onSelect={selectMenuItem}
          />
        )}
        <div
          className={styles.box}
          data-disabled={disabled}
          onClick={onBoxClick}
          onDragOver={onDragOver}
          onDrop={onDrop}
        >
          {queuedRuns.length > 0 && (
            <ul
              className={styles.queue}
              data-composer-queue
              data-editing={editing !== null && !editingGone ? true : undefined}
            >
              {queuedRuns.map((run, index) =>
                editing?.runId === run.id ? (
                  <li key={run.id}>
                    <QueuedMessageEditor
                      index={index + 1}
                      value={editing}
                      onChange={(value) => setEditing({ ...editing, ...value })}
                      onSave={() => saveEditing(run)}
                      onCancel={cancelEditing}
                    />
                  </li>
                ) : (
                  <li
                    key={run.id}
                    className={styles.queued}
                    data-queued-run={run.id}
                    data-steering={run.steering === true || undefined}
                  >
                    <span className={styles.queuedLabel}>
                      {run.steering === true ? (
                        <>
                          <LoaderCircle
                            size={12}
                            strokeWidth={2}
                            className={styles.spin}
                            aria-hidden
                          />
                          {t("composer.steering")}
                        </>
                      ) : (
                        t("composer.queued", { index: index + 1 })
                      )}
                    </span>
                    {run.queuedAttachments !== undefined && run.queuedAttachments.length > 0 && (
                      <AttachmentThumbs attachments={run.queuedAttachments} size="mini" />
                    )}
                    {isCompactRun(run) ? (
                      <span
                        className={`${styles.queuedText} selectable`}
                        title={run.compactInstructions}
                        data-queued-compaction
                      >
                        {t("composer.queuedCompaction")}
                        {run.compactInstructions === undefined
                          ? ""
                          : `: ${run.compactInstructions}`}
                      </span>
                    ) : (
                      <span
                        className={`${styles.queuedText} selectable`}
                        title={run.queuedText}
                        onDoubleClick={
                          onEditQueued === undefined || disabled || run.steering === true
                            ? undefined
                            : () => startEditing(run)
                        }
                      >
                        {run.queuedText}
                      </span>
                    )}
                    {onSteerQueued !== undefined &&
                      steerable &&
                      !disabled &&
                      !isCompactRun(run) &&
                      run.steering !== true && (
                        <Button
                          variant="ghost"
                          size="xs"
                          icon
                          aria-label={t("composer.steerQueued")}
                          title={t("composer.steerQueued")}
                          data-steer-queued
                          onClick={() => onSteerQueued(run)}
                        >
                          <CornerDownRight size={12} strokeWidth={1.75} aria-hidden />
                        </Button>
                      )}
                    {onEditQueued !== undefined &&
                      !disabled &&
                      !isCompactRun(run) &&
                      run.steering !== true && (
                        <Button
                          variant="ghost"
                          size="xs"
                          icon
                          aria-label={t("composer.editQueued")}
                          title={t("composer.editQueued")}
                          data-edit-queued
                          onClick={() => startEditing(run)}
                        >
                          <Pencil size={12} strokeWidth={1.75} aria-hidden />
                        </Button>
                      )}
                    {run.steering !== true && (
                      <Button
                        variant="ghost"
                        size="xs"
                        icon
                        aria-label={t("composer.cancelQueued")}
                        title={t("composer.cancelQueued")}
                        onClick={() => onCancelQueued(run)}
                      >
                        <X size={13} strokeWidth={1.75} aria-hidden />
                      </Button>
                    )}
                  </li>
                ),
              )}
            </ul>
          )}
          {rewinding !== null && (
            <div className={styles.rewind} data-composer-rewind>
              {rewinding.banner}
              <span className={styles.rewindActions}>
                <Button size="sm" variant="ghost" onClick={rewinding.onCancel}>
                  {t("common.cancel")}
                </Button>
                {rewinding.onSendInNewThread !== null && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={empty || sendBlocked}
                    onClick={sendInNewThread}
                  >
                    {t("rewind.sendInNewThread")}
                  </Button>
                )}
              </span>
            </div>
          )}
          {images.length > 0 && (
            <ul className={styles.images} data-composer-images>
              {images.map((image) => (
                <li
                  key={image.key}
                  className={styles.image}
                  data-status={image.status}
                  data-kind={image.image ? "image" : "file"}
                  title={image.name}
                >
                  {image.preview !== null && (
                    <img src={image.preview} alt={image.name} className={styles.imageThumb} />
                  )}
                  {!image.image && (
                    <>
                      <FileTypeIcon name={image.name} className={styles.fileIcon} />
                      <span className={styles.fileText}>
                        <span className={styles.fileName}>{image.name}</span>
                        <span className={styles.fileSize}>{formatFileSize(image.size)}</span>
                      </span>
                    </>
                  )}
                  {image.status === "uploading" && (
                    <LoaderCircle
                      size={16}
                      strokeWidth={2}
                      className={`${styles.imageState} ${styles.spin}`}
                      aria-label={t("attach.uploading")}
                    />
                  )}
                  {image.status === "failed" && (
                    <CircleAlert
                      size={16}
                      strokeWidth={2}
                      className={styles.imageState}
                      aria-label={t("attach.failed")}
                    />
                  )}
                  <Button
                    variant="ghost"
                    size="xs"
                    icon
                    className={styles.imageRemove}
                    aria-label={t("attach.remove")}
                    title={t("attach.remove")}
                    onClick={() =>
                      updateFiles(slot, (current) => current.filter((x) => x.key !== image.key))
                    }
                  >
                    <X size={12} strokeWidth={2} aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {livePastes(draft, pastes).length > 0 && (
            <ul className={styles.pastes} data-composer-pastes>
              {livePastes(draft, pastes).map((paste) => (
                <li key={paste.id} className={styles.paste} data-paste={paste.id}>
                  <ClipboardPaste
                    size={13}
                    strokeWidth={1.75}
                    className={styles.pasteIcon}
                    aria-hidden
                  />
                  <span className={styles.pasteToken}>{paste.token}</span>
                  <span className={styles.pastePreview} title={paste.text.slice(0, 600)}>
                    {pastePreview(paste.text)}
                  </span>
                  <Button
                    variant="ghost"
                    size="xs"
                    title={t("composer.paste.expandTitle")}
                    data-expand-paste
                    onClick={() => expandPaste(paste)}
                  >
                    {t("composer.paste.expand")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className={styles.inputWrap}>
            <textarea
              ref={textarea}
              className={styles.input}
              data-density="compact"
              rows={1}
              placeholder={
                disabled
                  ? disabledReason
                  : shownSuggestion !== null
                    ? shownSuggestion
                    : goalOn
                      ? t("goal.placeholder")
                      : plan?.on === true
                        ? t("composer.placeholderPlan")
                        : (busyPlaceholder ??
                          // 有 `/` 和 `@` 时在占位文字里提一句,不然用户不知道有
                          (menus === undefined
                            ? t("composer.placeholder")
                            : t("composer.placeholderWithMenus")))
              }
              aria-label={t("composer.label")}
              data-composer
              value={draft}
              disabled={disabled}
              aria-autocomplete={menus === undefined ? undefined : "list"}
              aria-expanded={menus === undefined ? undefined : trigger !== null}
              aria-controls={trigger !== null && menuItems.length > 0 ? menuId : undefined}
              aria-activedescendant={
                menuActiveId === null ? undefined : menuOptionId(menuId, menuActiveId)
              }
              onChange={(event) => {
                setDraft(event.target.value);
                composerTrigger.onEdit(event.target.value, event.target.selectionStart);
                if (event.target.value !== "") markTyping();
              }}
              onSelect={(event) =>
                composerTrigger.onCaret(
                  event.currentTarget.value,
                  event.currentTarget.selectionStart,
                )
              }
              onBlur={() => composerTrigger.close()}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
            />
            {shownSuggestion !== null && (
              <span className={styles.suggestHint} data-composer-suggestion aria-hidden>
                {t("composer.suggestionHint")}
              </span>
            )}
          </div>
          <div className={styles.bar}>
            <span className={styles.lead}>
              {attachGate !== undefined && (
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  hidden
                  data-attach-input
                  onChange={(event) => {
                    addFiles(Array.from(event.target.files ?? []));
                    event.target.value = "";
                  }}
                />
              )}
              {addItems.length > 0 && (
                <Menu
                  align="start"
                  disabled={disabled}
                  items={addItems}
                  onOpenChange={setAddOpen}
                  onCloseAutoFocus={(event) => {
                    if (pendingCaret.current === null) return;
                    event.preventDefault();
                    const at = pendingCaret.current;
                    pendingCaret.current = null;
                    placeCaret(at);
                  }}
                  trigger={
                    <Button
                      variant="ghost"
                      size="sm"
                      icon
                      disabled={disabled}
                      aria-label={t("composer.add")}
                      title={t("composer.add")}
                      data-composer-add
                    >
                      <Plus size={16} strokeWidth={1.75} trigger="auto" />
                    </Button>
                  }
                />
              )}
              {plan?.on === true && (
                <ModeChip
                  name="plan"
                  icon={
                    <ListChecks
                      size={14}
                      strokeWidth={1.75}
                      className={styles.modeChipIcon}
                      trigger="none"
                    />
                  }
                  label={t("plan.mode")}
                  closeLabel={t("plan.turnOff")}
                  disabled={disabled}
                  onClose={() => plan.onChange(false)}
                />
              )}
              {goalOn && (
                <>
                  <ModeChip
                    name="goal"
                    icon={
                      <Target
                        size={14}
                        strokeWidth={1.75}
                        className={styles.modeChipIcon}
                        aria-hidden
                      />
                    }
                    label={t("goal.mode")}
                    closeLabel={t("goal.off")}
                    disabled={disabled}
                    onClose={() => setGoal(false)}
                  />
                  {goalGate.asksApproval && (
                    <span className={styles.modeHint} title={t("goal.approvalHint")}>
                      {t("goal.approvalHint")}
                    </span>
                  )}
                </>
              )}
              {leading}
            </span>{" "}
            <span className={styles.actions}>
              <PromptLibraryPopover
                open={promptsOpen}
                onOpenChange={handlePromptsOpenChange}
                disabled={disabled}
                draft={draft}
                onInsert={insertPrompt}
                onCloseAutoFocus={(event) => {
                  if (pendingCaret.current === null) return;
                  event.preventDefault();
                  const at = pendingCaret.current;
                  pendingCaret.current = null;
                  placeCaret(at);
                }}
              />
              {trailing}
              <Button
                type={showStop ? "button" : "submit"}
                variant="primary"
                icon
                round
                disabled={
                  showStop ? disabled || activeRun.stopRequested : disabled || empty || sendBlocked
                }
                aria-label={
                  showStop
                    ? activeRun.stopRequested
                      ? t("composer.stopping")
                      : t("composer.stop")
                    : activeRun === undefined
                      ? t("composer.send")
                      : steerByDefault
                        ? t("composer.steerSend")
                        : t("composer.queueSend")
                }
                title={
                  showStop
                    ? activeRun.stopRequested
                      ? t("composer.stopping")
                      : t("composer.stop")
                    : (sendBlockedReason ??
                      (goalImages
                        ? t("goal.noImages")
                        : tooLong
                          ? t("composer.tooLong")
                          : sendTitle))
                }
                onClick={showStop ? () => onStop(activeRun) : undefined}
              >
                <IconSwap id={actionIconId}>
                  {showStop ? (
                    activeRun.stopRequested ? (
                      <LoaderCircle size={14} strokeWidth={2} className={styles.spin} aria-hidden />
                    ) : (
                      <Square size={11} strokeWidth={0} fill="currentColor" aria-hidden />
                    )
                  ) : (
                    <ArrowUp size={16} strokeWidth={2} trigger="auto" />
                  )}
                </IconSwap>
              </Button>
            </span>
          </div>
        </div>
      </div>
    </form>
  );
}
