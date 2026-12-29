import type { PromptItem } from "@zulv/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowUpDown,
  ChevronRight,
  Check,
  Code2,
  Copy,
  CopyPlus,
  Folder,
  FolderOpen,
  FolderX,
  Hash,
  Inbox,
  Layers,
  MessageSquareText,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { formatShortcut, getShortcutKeys, isMacPlatform } from "../commands/shortcuts.ts";
import { useDateTimeFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import { ShellLayout } from "../layout/ShellLayout.tsx";
import { useHistoryNav } from "../layout/historyNav.ts";
import { useScopes } from "../state/hooks.ts";
import { Alert } from "../ui/Alert.tsx";
import { Button } from "../ui/Button.tsx";
import { ContextMenu } from "../ui/ContextMenu.tsx";
import { CopyIcon } from "../ui/CopyIcon.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Menu, type MenuItem } from "../ui/Menu.tsx";
import { useCopied } from "../ui/useCopied.ts";
import { HighlightedText } from "./HighlightedText.tsx";
import {
  countUngrouped,
  duplicatePromptTitle,
  extractGroups,
  extractTags,
  filterPrompts,
  partitionPrompts,
  promptDisplayTitle,
  promptPreviewBody,
  promptStats,
  sameTags,
  type PromptFilterMode,
  type PromptGroupFilter,
  type PromptSortMode,
} from "./promptLibrary.ts";
import { usePromptLibrary } from "./promptStore.ts";
import { GroupPicker, TagEditor } from "./PromptTaxonomyControls.tsx";
import styles from "./PromptLibraryPage.module.css";

type Selection =
  | null
  | { readonly kind: "new" }
  | { readonly kind: "existing"; readonly id: string };

interface DraftState {
  readonly title: string;
  readonly content: string;
  readonly groupName: string;
  readonly tags: ReadonlyArray<string>;
  readonly pinned: boolean;
}

type PendingAction =
  | { readonly type: "select"; readonly id: string }
  | { readonly type: "new"; readonly groupName?: string }
  | { readonly type: "back" };

const MONO_STORAGE_KEY = "zulv.prompts.mono";
const DEFAULT_VISIBLE_TAGS = 8;
const GROUPS_COLLAPSED_KEY = "zulv.prompts.groupsCollapsed";
const TAGS_COLLAPSED_KEY = "zulv.prompts.tagsCollapsed";
const narrowMedia = matchMedia("(width < 720px)");
function subscribeNarrow(notify: () => void) {
  narrowMedia.addEventListener("change", notify);
  return () => narrowMedia.removeEventListener("change", notify);
}

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeFlag(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? "1" : "0");
  } catch {
    // 忽略存储限制
  }
}

const EMPTY_DRAFT: DraftState = {
  title: "",
  content: "",
  groupName: "",
  tags: [],
  pinned: false,
};

/**
 * 全屏提示词工作区：与用量页共用 `ShellLayout` 两栏骨架。
 * 左侧提供分组导航、多标签过滤、排序与列表浏览；右侧为文档式编辑区，支持行内分组与标签管理。
 */
export function PromptLibraryPage() {
  const { t } = useTranslation();
  const { formatDateTime, formatRelativeTime } = useDateTimeFormat();
  const navigate = useNavigate();
  const routeSearch = useSearch({ strict: false }) as { readonly id?: string };
  const requestedId =
    typeof routeSearch.id === "string" && routeSearch.id !== "" ? routeSearch.id : null;
  const { canGoBack, back } = useHistoryNav();
  const scopes = useScopes();
  const canWrite = scopes.has("write");
  const library = usePromptLibrary(true);
  const narrow = useSyncExternalStore(subscribeNarrow, () => narrowMedia.matches);
  const [copied, copy] = useCopied();

  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<PromptFilterMode>("all");
  const [groupFilter, setGroupFilter] = useState<PromptGroupFilter>(null);
  const [selectedTags, setSelectedTags] = useState<ReadonlyArray<string>>([]);
  const [tagsExpanded, setTagsExpanded] = useState(false);
  const [sortMode, setSortMode] = useState<PromptSortMode>("default");
  const [selection, setSelection] = useState<Selection>(null);
  const [draft, setDraft] = useState<DraftState>(EMPTY_DRAFT);
  const [mono, setMono] = useState(() => readFlag(MONO_STORAGE_KEY));
  const [groupsCollapsed, setGroupsCollapsed] = useState(() => readFlag(GROUPS_COLLAPSED_KEY));
  const [tagsCollapsed, setTagsCollapsed] = useState(() => readFlag(TAGS_COLLAPSED_KEY));
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [contextDeleteTarget, setContextDeleteTarget] = useState<PromptItem | null>(null);
  const [renameGroupDialog, setRenameGroupDialog] = useState<{
    readonly from: string;
    readonly value: string;
  } | null>(null);
  const [clearGroupTarget, setClearGroupTarget] = useState<string | null>(null);
  const [groupBusy, setGroupBusy] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const appliedRouteIdRef = useRef<string | null>(null);
  const contentRef = useRef<HTMLTextAreaElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const savedTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
    },
    [],
  );

  const groups = useMemo(() => extractGroups(library.items), [library.items]);
  const ungroupedCount = useMemo(() => countUngrouped(library.items), [library.items]);
  const allTags = useMemo(() => extractTags(library.items), [library.items]);
  const pinnedCount = useMemo(
    () => library.items.reduce((count, item) => count + (item.pinned ? 1 : 0), 0),
    [library.items],
  );

  // 当前分组/视图范围下的标签统计；保持已选中的标签始终可见便于取消。
  const scopedItemsForTags = useMemo(
    () =>
      library.items.filter((item) => {
        if (filterMode === "pinned" && !item.pinned) return false;
        if (groupFilter !== null && item.groupName !== groupFilter) return false;
        return true;
      }),
    [library.items, filterMode, groupFilter],
  );
  const availableTags = useMemo(() => {
    const facets = extractTags(scopedItemsForTags);
    const known = new Set(facets.map((tag) => tag.name.toLowerCase()));
    const extra = selectedTags
      .filter((tag) => !known.has(tag.toLowerCase()))
      .map((name) => ({ name, count: 0 }));
    return [...extra, ...facets];
  }, [scopedItemsForTags, selectedTags]);

  const filtered = useMemo(
    () =>
      filterPrompts(library.items, query, {
        filter: filterMode,
        group: groupFilter,
        tags: selectedTags,
        sort: sortMode,
      }),
    [library.items, query, filterMode, groupFilter, selectedTags, sortMode],
  );
  const { pinned, others } = useMemo(() => partitionPrompts(filtered), [filtered]);
  const showGroups =
    query.trim() === "" &&
    filterMode === "all" &&
    groupFilter === null &&
    selectedTags.length === 0 &&
    sortMode === "default" &&
    pinned.length > 0 &&
    others.length > 0;

  const selectedItem =
    selection?.kind === "existing"
      ? (library.items.find((item) => item.id === selection.id) ?? null)
      : null;

  const isDirty =
    selection?.kind === "new"
      ? draft.title.trim() !== "" || draft.content.trim() !== "" || draft.tags.length > 0
      : selectedItem !== null
        ? draft.title !== selectedItem.title ||
          draft.content !== selectedItem.content ||
          draft.groupName !== selectedItem.groupName ||
          !sameTags(draft.tags, selectedItem.tags) ||
          draft.pinned !== selectedItem.pinned
        : false;

  const errorText = actionError ?? (library.error !== null ? t("prompts.errorLoad") : null);

  const loadExistingIntoEditor = useCallback((item: PromptItem) => {
    setSelection({ kind: "existing", id: item.id });
    setDraft({
      title: item.title,
      content: item.content,
      groupName: item.groupName,
      tags: [...item.tags],
      pinned: item.pinned,
    });
    setConfirmDeleteId(null);
    setActionError(null);
    setSavedFlash(false);
  }, []);

  // 初次加载或带 ?id= 进入时自动选中对应提示词，避免宽屏右侧大片空白。
  useEffect(() => {
    if (!library.loaded) return;
    if (requestedId !== null && appliedRouteIdRef.current !== requestedId) {
      const target = library.items.find((item) => item.id === requestedId);
      appliedRouteIdRef.current = requestedId;
      if (target !== undefined) {
        loadExistingIntoEditor(target);
        return;
      }
    }
    if (selection === null && !narrow && library.items.length > 0) {
      loadExistingIntoEditor(library.items[0]!);
    }
  }, [library.loaded, library.items, requestedId, selection, narrow, loadExistingIntoEditor]);

  // 当前选中的条目若被刷新或外部删除，切到相邻条目或清空。
  useEffect(() => {
    if (selection?.kind !== "existing" || !library.loaded) return;
    if (library.items.some((item) => item.id === selection.id)) return;
    const fallback = filtered[0] ?? library.items[0] ?? null;
    if (fallback !== null && !narrow) loadExistingIntoEditor(fallback);
    else {
      setSelection(null);
      setDraft(EMPTY_DRAFT);
    }
  }, [selection, library.loaded, library.items, filtered, narrow, loadExistingIntoEditor]);

  // 如果当前过滤的分组已经没有任何条目（例如最后一条移走了），回到全部分组。
  useEffect(() => {
    if (!library.loaded || groupFilter === null || groupFilter === "") return;
    if (!groups.some((group) => group.name === groupFilter)) {
      setGroupFilter(null);
    }
  }, [library.loaded, groupFilter, groups]);

  function flashSaved() {
    setSavedFlash(true);
    if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
    savedTimerRef.current = window.setTimeout(() => setSavedFlash(false), 1800);
  }

  function toggleMono() {
    setMono((prev) => {
      const next = !prev;
      writeFlag(MONO_STORAGE_KEY, next);
      return next;
    });
  }

  function toggleGroupsCollapsed() {
    writeFlag(GROUPS_COLLAPSED_KEY, !groupsCollapsed);
    setGroupsCollapsed(!groupsCollapsed);
  }

  function toggleTagsCollapsed() {
    writeFlag(TAGS_COLLAPSED_KEY, !tagsCollapsed);
    setTagsCollapsed(!tagsCollapsed);
  }

  function toggleTagFilter(tag: string) {
    const key = tag.toLowerCase();
    setSelectedTags((prev) =>
      prev.some((existing) => existing.toLowerCase() === key)
        ? prev.filter((existing) => existing.toLowerCase() !== key)
        : [...prev, tag],
    );
  }

  function leavePage() {
    if (canGoBack) back();
    else void navigate({ to: "/" });
  }

  function executeAction(action: PendingAction) {
    setPendingAction(null);
    setConfirmDeleteId(null);
    setActionError(null);
    switch (action.type) {
      case "back":
        if (narrow && selection !== null) {
          setSelection(null);
          setDraft(EMPTY_DRAFT);
        } else {
          leavePage();
        }
        return;
      case "new": {
        if (!canWrite) return;
        const presetGroup =
          action.groupName !== undefined
            ? action.groupName
            : groupFilter !== null && groupFilter !== ""
              ? groupFilter
              : "";
        setSelection({ kind: "new" });
        setDraft({
          title: "",
          content: "",
          groupName: presetGroup,
          tags: [],
          pinned: false,
        });
        setSavedFlash(false);
        requestAnimationFrame(() => titleRef.current?.focus());
        return;
      }
      case "select": {
        const target = library.items.find((item) => item.id === action.id);
        if (target !== undefined) loadExistingIntoEditor(target);
        return;
      }
    }
  }

  function guardAction(action: PendingAction) {
    if (action.type === "select" && selection?.kind === "existing" && selection.id === action.id) {
      return;
    }
    if (isDirty) {
      setPendingAction(action);
      return;
    }
    executeAction(action);
  }

  async function saveCurrent(): Promise<boolean> {
    if (!canWrite || selection === null || saving || draft.content.trim() === "") return false;
    setSaving(true);
    setActionError(null);
    try {
      const saved =
        selection.kind === "new"
          ? await library.create({
              title: draft.title,
              content: draft.content,
              groupName: draft.groupName,
              tags: draft.tags,
              pinned: draft.pinned,
            })
          : await library.update({
              id: selection.id,
              title: draft.title,
              content: draft.content,
              groupName: draft.groupName,
              tags: draft.tags,
              pinned: draft.pinned,
            });
      setSelection({ kind: "existing", id: saved.id });
      setDraft({
        title: saved.title,
        content: saved.content,
        groupName: saved.groupName,
        tags: [...saved.tags],
        pinned: saved.pinned,
      });
      flashSaved();
      return true;
    } catch {
      setActionError(t("prompts.errorSave"));
      return false;
    } finally {
      setSaving(false);
    }
  }

  function onSubmitEditor(event: FormEvent) {
    event.preventDefault();
    void saveCurrent();
  }

  function discardEdits() {
    setActionError(null);
    setConfirmDeleteId(null);
    if (selection?.kind === "new") {
      const fallback = filtered[0] ?? library.items[0] ?? null;
      if (fallback !== null && !narrow) loadExistingIntoEditor(fallback);
      else {
        setSelection(null);
        setDraft(EMPTY_DRAFT);
      }
    } else if (selectedItem !== null) {
      setDraft({
        title: selectedItem.title,
        content: selectedItem.content,
        groupName: selectedItem.groupName,
        tags: [...selectedItem.tags],
        pinned: selectedItem.pinned,
      });
    }
  }

  async function togglePinItem(item: PromptItem) {
    if (!canWrite) return;
    setActionError(null);
    try {
      const updated = await library.update({ id: item.id, pinned: !item.pinned });
      if (selection?.kind === "existing" && selection.id === updated.id) {
        setDraft((prev) => ({ ...prev, pinned: updated.pinned }));
      }
    } catch {
      setActionError(t("prompts.errorSave"));
    }
  }

  async function togglePinEditor() {
    if (!canWrite || selection === null) return;
    if (selection.kind === "existing" && selectedItem !== null && !isDirty) {
      await togglePinItem(selectedItem);
      return;
    }
    setDraft((prev) => ({ ...prev, pinned: !prev.pinned }));
  }

  async function duplicateItem(item: PromptItem) {
    if (!canWrite) return;
    setActionError(null);
    try {
      const created = await library.create({
        title: duplicatePromptTitle(item.title, t("prompts.duplicateSuffix")),
        content: item.content,
        groupName: item.groupName,
        tags: item.tags,
        pinned: false,
      });
      loadExistingIntoEditor(created);
      flashSaved();
    } catch {
      setActionError(t("prompts.errorSave"));
    }
  }

  async function performDelete(item: PromptItem) {
    if (!canWrite || deletingId !== null) return;
    setDeletingId(item.id);
    setActionError(null);
    const currentIndex = filtered.findIndex((candidate) => candidate.id === item.id);
    const nextCandidate = filtered[currentIndex + 1] ?? filtered[currentIndex - 1] ?? null;
    try {
      await library.remove(item.id);
      setConfirmDeleteId(null);
      setContextDeleteTarget(null);
      if (selection?.kind === "existing" && selection.id === item.id) {
        if (nextCandidate !== null && !narrow) loadExistingIntoEditor(nextCandidate);
        else {
          setSelection(null);
          setDraft(EMPTY_DRAFT);
        }
      }
    } catch {
      setActionError(t("prompts.errorDelete"));
    } finally {
      setDeletingId(null);
    }
  }

  async function submitRenameGroup(event?: FormEvent) {
    event?.preventDefault();
    if (!canWrite || renameGroupDialog === null || groupBusy) return;
    const from = renameGroupDialog.from;
    const to = renameGroupDialog.value.trim();
    if (to === "" || to === from) {
      setRenameGroupDialog(null);
      return;
    }
    setGroupBusy(true);
    setActionError(null);
    try {
      await library.renameGroup(from, to);
      if (groupFilter === from) setGroupFilter(to);
      if (draft.groupName === from) {
        setDraft((prev) => ({ ...prev, groupName: to }));
      }
      setRenameGroupDialog(null);
    } catch {
      setActionError(t("prompts.errorSave"));
    } finally {
      setGroupBusy(false);
    }
  }

  async function confirmClearGroup() {
    if (!canWrite || clearGroupTarget === null || groupBusy) return;
    const target = clearGroupTarget;
    setGroupBusy(true);
    setActionError(null);
    try {
      await library.clearGroup(target);
      if (groupFilter === target) setGroupFilter(null);
      if (draft.groupName === target) {
        setDraft((prev) => ({ ...prev, groupName: "" }));
      }
      setClearGroupTarget(null);
    } catch {
      setActionError(t("prompts.errorSave"));
    } finally {
      setGroupBusy(false);
    }
  }

  function onPageKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const mac = isMacPlatform();
    const modKey = mac ? event.metaKey : event.ctrlKey;
    if (modKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (selection !== null && (isDirty || selection.kind === "new")) {
        void saveCurrent();
      }
      return;
    }
    if (modKey && event.key === "Enter") {
      if (selection !== null && (isDirty || selection.kind === "new")) {
        event.preventDefault();
        void saveCurrent();
      }
      return;
    }
    if (event.key === "Escape" && confirmDeleteId !== null) {
      event.preventDefault();
      setConfirmDeleteId(null);
    }
  }

  function onListKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (filtered.length === 0) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const currentId = selection?.kind === "existing" ? selection.id : null;
    const index = currentId === null ? -1 : filtered.findIndex((item) => item.id === currentId);
    const nextIndex =
      event.key === "ArrowDown"
        ? (index + 1) % filtered.length
        : (index - 1 + filtered.length) % filtered.length;
    const next = filtered[nextIndex];
    if (next !== undefined) guardAction({ type: "select", id: next.id });
  }

  const mac = isMacPlatform();
  const mod = mac ? "⌘" : "Ctrl+";
  const shortcutLabel = formatShortcut(getShortcutKeys("toggle-prompt-library"), mac);
  const stats = promptStats(draft.content);

  const sortMenuItems: ReadonlyArray<MenuItem> = [
    {
      label: t("prompts.sortDefault"),
      checked: sortMode === "default",
      onSelect: () => setSortMode("default"),
    },
    {
      label: t("prompts.sortMostUsed"),
      checked: sortMode === "mostUsed",
      onSelect: () => setSortMode("mostUsed"),
    },
    {
      label: t("prompts.sortRecentlyUpdated"),
      checked: sortMode === "recentlyUpdated",
      onSelect: () => setSortMode("recentlyUpdated"),
    },
    {
      label: t("prompts.sortTitle"),
      checked: sortMode === "title",
      onSelect: () => setSortMode("title"),
    },
  ];

  function groupContextMenu(groupName: string): ReadonlyArray<MenuItem> {
    if (!canWrite) return [];
    return [
      {
        label: t("prompts.newInGroup"),
        icon: <Plus size={14} strokeWidth={1.75} aria-hidden />,
        onSelect: () => {
          setFilterMode("all");
          setGroupFilter(groupName);
          guardAction({ type: "new", groupName });
        },
      },
      {
        label: t("prompts.renameGroup"),
        icon: <Pencil size={14} strokeWidth={1.75} aria-hidden />,
        onSelect: () => setRenameGroupDialog({ from: groupName, value: groupName }),
      },
      {
        label: t("prompts.clearGroup"),
        icon: <FolderX size={14} strokeWidth={1.75} aria-hidden />,
        danger: true,
        separatorBefore: true,
        onSelect: () => setClearGroupTarget(groupName),
      },
    ];
  }

  function rowContextMenu(item: PromptItem): ReadonlyArray<MenuItem> {
    const items: MenuItem[] = [
      {
        label: t("common.copy"),
        icon: <Copy size={14} strokeWidth={1.75} aria-hidden />,
        onSelect: () => copy(item.content),
      },
    ];
    if (canWrite) {
      items.push(
        {
          label: item.pinned ? t("prompts.unpin") : t("prompts.pin"),
          icon: item.pinned ? (
            <PinOff size={14} strokeWidth={1.75} aria-hidden />
          ) : (
            <Pin size={14} strokeWidth={1.75} aria-hidden />
          ),
          onSelect: () => void togglePinItem(item),
        },
        {
          label: t("prompts.duplicate"),
          icon: <CopyPlus size={14} strokeWidth={1.75} aria-hidden />,
          onSelect: () => void duplicateItem(item),
        },
        {
          label: t("prompts.delete"),
          icon: <Trash2 size={14} strokeWidth={1.75} aria-hidden />,
          danger: true,
          separatorBefore: true,
          onSelect: () => setContextDeleteTarget(item),
        },
      );
    }
    return items;
  }

  function renderListItem(item: PromptItem) {
    const active = selection?.kind === "existing" && selection.id === item.id;
    const title = promptDisplayTitle(item, t("prompts.untitled"));
    const body = promptPreviewBody(item);
    const activityAt = item.lastUsedAt ?? item.updatedAt;
    const showGroupBadge = groupFilter === null && item.groupName !== "";
    const showBadges = showGroupBadge || item.tags.length > 0;
    return (
      <ContextMenu key={item.id} items={() => rowContextMenu(item)}>
        <div className={styles.row} data-prompt-item={item.id} data-active={active || undefined}>
          <button
            type="button"
            className={styles.rowButton}
            aria-current={active ? "true" : undefined}
            onClick={() => guardAction({ type: "select", id: item.id })}
          >
            <span className={styles.rowTop}>
              {item.pinned && (
                <Pin
                  size={11}
                  strokeWidth={2}
                  className={styles.pinMark}
                  aria-label={t("prompts.pinned")}
                />
              )}
              <span className={styles.rowTitle}>
                <HighlightedText text={title} query={query} markClassName={styles.mark} />
              </span>
            </span>
            {body !== "" && (
              <span className={styles.rowPreview}>
                <HighlightedText text={body} query={query} markClassName={styles.mark} />
              </span>
            )}
            {showBadges && (
              <span className={styles.rowBadges}>
                {showGroupBadge && (
                  <span className={styles.rowGroupBadge}>
                    <Folder size={10} strokeWidth={1.75} aria-hidden />
                    <span>{item.groupName}</span>
                  </span>
                )}
                {item.tags.slice(0, 3).map((tag) => (
                  <span key={tag} className={styles.rowTagBadge}>
                    #{tag}
                  </span>
                ))}
                {item.tags.length > 3 && (
                  <span className={styles.rowTagMore}>+{item.tags.length - 3}</span>
                )}
              </span>
            )}
            <span className={styles.rowMeta}>
              {item.useCount > 0 && <span>{t("prompts.useCount", { count: item.useCount })}</span>}
              <time dateTime={activityAt} title={formatDateTime(activityAt)}>
                {formatRelativeTime(activityAt)}
              </time>
            </span>
          </button>
          {canWrite && (
            <Button
              variant="ghost"
              size="xs"
              icon
              className={styles.rowPinAction}
              aria-label={item.pinned ? t("prompts.unpin") : t("prompts.pin")}
              title={item.pinned ? t("prompts.unpin") : t("prompts.pin")}
              data-prompt-pin={item.id}
              onClick={(event) => {
                event.stopPropagation();
                void togglePinItem(item);
              }}
            >
              {item.pinned ? (
                <PinOff size={12} strokeWidth={1.75} aria-hidden />
              ) : (
                <Pin size={12} strokeWidth={1.75} aria-hidden />
              )}
            </Button>
          )}
        </div>
      </ContextMenu>
    );
  }

  const scopeTitle =
    groupFilter !== null
      ? groupFilter === ""
        ? t("prompts.ungrouped")
        : groupFilter
      : filterMode === "pinned"
        ? t("prompts.filterPinned")
        : t("prompts.filterAll");

  const visibleTags = tagsExpanded ? availableTags : availableTags.slice(0, DEFAULT_VISIBLE_TAGS);
  const hiddenTagCount = Math.max(0, availableTags.length - visibleTags.length);
  const hasAnyFilter =
    query.trim() !== "" || filterMode !== "all" || groupFilter !== null || selectedTags.length > 0;

  const sidebar = (
    <aside className={styles.sidebar} aria-label={t("prompts.title")}>
      <header className={styles.sidebarHeader}>
        <Button
          variant="ghost"
          className={styles.back}
          title={t("prompts.pageBack")}
          onClick={() => guardAction({ type: "back" })}
        >
          <ArrowLeft size={14} strokeWidth={1.75} aria-hidden />
          <span>{t("prompts.title")}</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          icon
          aria-label={t("prompts.refresh")}
          title={t("prompts.refresh")}
          disabled={library.loading}
          onClick={() => void library.refresh().catch(() => {})}
        >
          <RefreshCw
            size={14}
            strokeWidth={1.75}
            className={library.loading ? styles.spinning : undefined}
            aria-hidden
          />
        </Button>
        {canWrite && (
          <Button
            variant="ghost"
            size="sm"
            icon
            aria-label={t("prompts.newPrompt")}
            title={t("prompts.newPrompt")}
            data-prompt-new
            onClick={() => guardAction({ type: "new" })}
          >
            <Plus size={15} strokeWidth={2} aria-hidden />
          </Button>
        )}
      </header>

      <div className={styles.sidebarControls} data-density="compact" onKeyDown={onListKeyDown}>
        <label className={styles.searchWrap}>
          <Search size={14} strokeWidth={1.75} className={styles.searchIcon} aria-hidden />
          <input
            ref={searchRef}
            type="text"
            className={styles.searchInput}
            value={query}
            placeholder={t("prompts.searchPlaceholder")}
            aria-label={t("prompts.searchPlaceholder")}
            data-prompt-search
            onChange={(event) => setQuery(event.target.value)}
          />
          {query !== "" && (
            <button
              type="button"
              className={styles.clearBtn}
              aria-label={t("prompts.clearSearch")}
              title={t("prompts.clearSearch")}
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
            >
              <X size={12} strokeWidth={1.75} aria-hidden />
            </button>
          )}
        </label>

        <div className={styles.filters}>
          {/* 分组导航：数据多时按文件夹式分组快速切换 */}
          <nav className={styles.navSection} aria-label={t("prompts.groupsHeading")}>
            <button
              type="button"
              className={styles.navItem}
              aria-current={filterMode === "all" && groupFilter === null ? "true" : undefined}
              onClick={() => {
                setFilterMode("all");
                setGroupFilter(null);
              }}
            >
              <Layers size={13} strokeWidth={1.75} className={styles.navIcon} aria-hidden />
              <span className={styles.navLabel}>{t("prompts.filterAll")}</span>
              <span className={styles.navCount}>{library.items.length}</span>
            </button>

            <button
              type="button"
              className={styles.navItem}
              aria-current={filterMode === "pinned" && groupFilter === null ? "true" : undefined}
              onClick={() => {
                setFilterMode("pinned");
                setGroupFilter(null);
              }}
            >
              <Pin size={13} strokeWidth={1.75} className={styles.navIcon} aria-hidden />
              <span className={styles.navLabel}>{t("prompts.filterPinned")}</span>
              <span className={styles.navCount}>{pinnedCount}</span>
            </button>

            {groups.length > 0 && ungroupedCount > 0 && (
              <button
                type="button"
                className={styles.navItem}
                aria-current={groupFilter === "" ? "true" : undefined}
                onClick={() => {
                  setFilterMode("all");
                  setGroupFilter("");
                }}
              >
                <Inbox size={13} strokeWidth={1.75} className={styles.navIcon} aria-hidden />
                <span className={styles.navLabel}>{t("prompts.ungrouped")}</span>
                <span className={styles.navCount}>{ungroupedCount}</span>
              </button>
            )}

            {groups.length > 0 && (
              <div className={styles.groupListWrap}>
                <button
                  type="button"
                  className={styles.sectionToggle}
                  aria-expanded={!groupsCollapsed}
                  data-prompt-groups-toggle
                  onClick={toggleGroupsCollapsed}
                >
                  <ChevronRight size={11} strokeWidth={2} className={styles.chevron} aria-hidden />
                  {t("prompts.groupsHeading")}
                </button>
                <div className={styles.groupList} hidden={groupsCollapsed}>
                  {groups.map((group) => {
                    const active = groupFilter === group.name;
                    return (
                      <ContextMenu
                        key={group.name}
                        items={() => groupContextMenu(group.name)}
                        disabled={!canWrite}
                      >
                        <div
                          className={styles.groupNavRow}
                          data-active={active || undefined}
                          data-editable={canWrite || undefined}
                        >
                          <button
                            type="button"
                            className={styles.navItem}
                            aria-current={active ? "true" : undefined}
                            data-prompt-group-nav={group.name}
                            onClick={() => {
                              setFilterMode("all");
                              setGroupFilter(group.name);
                            }}
                          >
                            {active ? (
                              <FolderOpen
                                size={13}
                                strokeWidth={1.75}
                                className={styles.navIcon}
                                aria-hidden
                              />
                            ) : (
                              <Folder
                                size={13}
                                strokeWidth={1.75}
                                className={styles.navIcon}
                                aria-hidden
                              />
                            )}
                            <span className={styles.navLabel}>{group.name}</span>
                            <span className={styles.navCount}>{group.count}</span>
                          </button>
                          {canWrite && (
                            <Menu
                              align="end"
                              items={groupContextMenu(group.name)}
                              trigger={
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  icon
                                  className={styles.groupMoreBtn}
                                  aria-label={group.name}
                                >
                                  <MoreHorizontal size={12} strokeWidth={1.75} aria-hidden />
                                </Button>
                              }
                            />
                          )}
                        </div>
                      </ContextMenu>
                    );
                  })}
                </div>
              </div>
            )}
          </nav>

          {/* 标签过滤区：多选叠加快速锁定目标提示词 */}
          {availableTags.length > 0 && (
            <div className={styles.tagFilterSection}>
              <div className={styles.sectionHead}>
                <button
                  type="button"
                  className={styles.sectionToggle}
                  aria-expanded={!tagsCollapsed}
                  data-prompt-tags-toggle
                  onClick={toggleTagsCollapsed}
                >
                  <ChevronRight size={11} strokeWidth={2} className={styles.chevron} aria-hidden />
                  <Tag size={11} strokeWidth={1.75} aria-hidden />
                  {t("prompts.tagsHeading")}
                  {tagsCollapsed && selectedTags.length > 0 && (
                    <span className={styles.navCount}>{selectedTags.length}</span>
                  )}
                </button>
                {selectedTags.length > 0 && (
                  <button
                    type="button"
                    className={styles.clearInlineBtn}
                    onClick={() => setSelectedTags([])}
                  >
                    {t("prompts.clearFilters")}
                  </button>
                )}
              </div>
              <div className={styles.tagCloud} hidden={tagsCollapsed}>
                {visibleTags.map((tag) => {
                  const active = selectedTags.some(
                    (selected) => selected.toLowerCase() === tag.name.toLowerCase(),
                  );
                  return (
                    <button
                      key={tag.name}
                      type="button"
                      className={styles.tagChip}
                      aria-pressed={active}
                      data-prompt-tag-filter={tag.name}
                      onClick={() => toggleTagFilter(tag.name)}
                    >
                      <Hash size={10} strokeWidth={2} aria-hidden />
                      <span>{tag.name}</span>
                      {tag.count > 0 && <span className={styles.tagChipCount}>{tag.count}</span>}
                    </button>
                  );
                })}
                {hiddenTagCount > 0 && (
                  <button
                    type="button"
                    className={styles.tagMoreBtn}
                    onClick={() => setTagsExpanded(true)}
                  >
                    {t("prompts.moreTags", { count: hiddenTagCount })}
                  </button>
                )}
                {tagsExpanded && availableTags.length > DEFAULT_VISIBLE_TAGS && (
                  <button
                    type="button"
                    className={styles.tagMoreBtn}
                    onClick={() => setTagsExpanded(false)}
                  >
                    {t("prompts.collapseTags")}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        <div className={styles.listToolbar}>
          <span className={styles.listToolbarLabel}>
            <span>{scopeTitle}</span>
            <span className={styles.listToolbarCount}>
              {t("prompts.resultCount", { count: filtered.length })}
            </span>
          </span>
          <Menu
            align="end"
            items={sortMenuItems}
            trigger={
              <Button
                variant="ghost"
                size="xs"
                icon
                aria-label={t("prompts.sortLabel")}
                title={t("prompts.sortLabel")}
                className={sortMode !== "default" ? styles.sortActive : undefined}
              >
                <ArrowUpDown size={13} strokeWidth={1.75} aria-hidden />
              </Button>
            }
          />
        </div>
      </div>

      <div
        className={styles.listScroll}
        data-density="compact"
        data-prompt-list
        onKeyDown={onListKeyDown}
      >
        {library.loading && !library.loaded ? (
          <div className={styles.listEmpty} role="status">
            {t("prompts.loading")}
          </div>
        ) : filtered.length === 0 ? (
          <div className={styles.listEmpty}>
            <span>
              {query.trim() !== "" || selectedTags.length > 0 || groupFilter !== null
                ? t("prompts.noMatch")
                : filterMode === "pinned"
                  ? t("prompts.noPinned")
                  : t("prompts.empty")}
            </span>
            {hasAnyFilter && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  setQuery("");
                  setFilterMode("all");
                  setGroupFilter(null);
                  setSelectedTags([]);
                }}
              >
                {t("prompts.showAll")}
              </Button>
            )}
          </div>
        ) : showGroups ? (
          <>
            <div className={styles.groupHeading}>{t("prompts.groupPinned")}</div>
            {pinned.map(renderListItem)}
            <div className={styles.groupHeading}>{t("prompts.groupOthers")}</div>
            {others.map(renderListItem)}
          </>
        ) : (
          filtered.map(renderListItem)
        )}
      </div>

      {canWrite && (
        <div className={styles.sidebarFooter}>
          <button
            type="button"
            className={styles.addBtn}
            onClick={() => guardAction({ type: "new" })}
          >
            <Plus size={14} strokeWidth={2} aria-hidden />
            <span>{t("prompts.newPrompt")}</span>
          </button>
        </div>
      )}
    </aside>
  );

  const main = (
    <main className={styles.main} data-prompt-library-page>
      {selection !== null ? (
        <form className={styles.editorShell} onSubmit={onSubmitEditor}>
          <header className={styles.mainHeader}>
            <div className={styles.mainHeaderLeft}>
              {narrow && (
                <Button variant="ghost" size="sm" onClick={() => guardAction({ type: "back" })}>
                  <ArrowLeft size={14} strokeWidth={1.75} aria-hidden />
                  {t("prompts.back")}
                </Button>
              )}
              <span
                className={styles.statusPill}
                data-state={
                  selection.kind === "new"
                    ? "new"
                    : isDirty
                      ? "dirty"
                      : savedFlash
                        ? "saved"
                        : "clean"
                }
              >
                {savedFlash && !isDirty ? (
                  <Check size={12} strokeWidth={2.25} aria-hidden />
                ) : (
                  <i className={styles.statusDot} aria-hidden />
                )}
                <span>
                  {selection.kind === "new"
                    ? t("prompts.statusNew")
                    : isDirty
                      ? t("prompts.statusUnsaved")
                      : t("prompts.statusSaved")}
                </span>
              </span>
            </div>

            <div className={styles.mainHeaderActions}>
              {canWrite && (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-pressed={draft.pinned}
                  className={draft.pinned ? styles.pinActive : undefined}
                  onClick={() => void togglePinEditor()}
                >
                  {draft.pinned ? (
                    <PinOff size={14} strokeWidth={1.75} aria-hidden />
                  ) : (
                    <Pin size={14} strokeWidth={1.75} aria-hidden />
                  )}
                  <span className={styles.actionLabel}>
                    {draft.pinned ? t("prompts.pinned") : t("prompts.pin")}
                  </span>
                </Button>
              )}

              {draft.content.trim() !== "" && (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={t("common.copy")}
                  title={copied ? t("common.copied") : t("common.copy")}
                  onClick={() => copy(draft.content)}
                >
                  <CopyIcon copied={copied} size={14} />
                  <span className={styles.actionLabel}>
                    {copied ? t("common.copied") : t("common.copy")}
                  </span>
                </Button>
              )}

              {canWrite && selectedItem !== null && (
                <Button
                  variant="ghost"
                  size="sm"
                  icon
                  aria-label={t("prompts.duplicate")}
                  title={t("prompts.duplicate")}
                  onClick={() => void duplicateItem(selectedItem)}
                >
                  <CopyPlus size={14} strokeWidth={1.75} aria-hidden />
                </Button>
              )}

              {canWrite &&
                selectedItem !== null &&
                (confirmDeleteId === selectedItem.id ? (
                  <span className={styles.confirmGroup}>
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={deletingId !== null}
                      data-prompt-delete-confirm={selectedItem.id}
                      onClick={() => void performDelete(selectedItem)}
                    >
                      {t("prompts.confirmDelete")}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setConfirmDeleteId(null)}>
                      {t("common.cancel")}
                    </Button>
                  </span>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon
                    className={styles.deleteBtn}
                    aria-label={t("prompts.delete")}
                    title={t("prompts.delete")}
                    disabled={deletingId !== null}
                    data-prompt-delete={selectedItem.id}
                    onClick={() => setConfirmDeleteId(selectedItem.id)}
                  >
                    <Trash2 size={14} strokeWidth={1.75} aria-hidden />
                  </Button>
                ))}

              {canWrite && (isDirty || selection.kind === "new") && (
                <>
                  <span className={styles.headerSep} aria-hidden />
                  <Button variant="ghost" size="sm" onClick={discardEdits}>
                    {selection.kind === "new" ? t("common.cancel") : t("prompts.discard")}
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    type="submit"
                    disabled={saving || draft.content.trim() === ""}
                    data-prompt-save
                  >
                    {t("prompts.save")}
                  </Button>
                </>
              )}
            </div>
          </header>

          {errorText !== null && (
            <div className={styles.alertWrap}>
              <Alert tone="danger" title={errorText} />
            </div>
          )}

          <div className={styles.editorCanvas}>
            <div className={styles.editorColumn}>
              <input
                ref={titleRef}
                type="text"
                className={styles.titleInput}
                value={draft.title}
                readOnly={!canWrite}
                maxLength={200}
                placeholder={t("prompts.titlePlaceholder")}
                aria-label={t("prompts.titleLabel")}
                data-prompt-title-input
                onChange={(event) => setDraft((prev) => ({ ...prev, title: event.target.value }))}
              />

              {/* 行内分组与标签属性条 */}
              <div className={styles.taxonomyBar}>
                <GroupPicker
                  value={draft.groupName}
                  groups={groups}
                  disabled={!canWrite}
                  onChange={(groupName) => setDraft((prev) => ({ ...prev, groupName }))}
                />
                <span className={styles.taxonomyDivider} aria-hidden />
                <TagEditor
                  tags={draft.tags}
                  suggestions={allTags}
                  disabled={!canWrite}
                  onChange={(tags) => setDraft((prev) => ({ ...prev, tags }))}
                />
              </div>

              {selectedItem !== null && (
                <div className={styles.metaBar}>
                  {selectedItem.useCount > 0 && (
                    <span>{t("prompts.useCount", { count: selectedItem.useCount })}</span>
                  )}
                  {selectedItem.lastUsedAt !== null && (
                    <span title={formatDateTime(selectedItem.lastUsedAt)}>
                      {t("prompts.lastUsed", {
                        time: formatRelativeTime(selectedItem.lastUsedAt),
                      })}
                    </span>
                  )}
                  <span title={formatDateTime(selectedItem.updatedAt)}>
                    {t("prompts.updatedAt", {
                      time: formatRelativeTime(selectedItem.updatedAt),
                    })}
                  </span>
                </div>
              )}

              <textarea
                ref={contentRef}
                className={styles.contentInput}
                data-mono={mono || undefined}
                value={draft.content}
                readOnly={!canWrite}
                placeholder={t("prompts.contentPlaceholder")}
                aria-label={t("prompts.contentLabel")}
                data-prompt-content-input
                onChange={(event) => setDraft((prev) => ({ ...prev, content: event.target.value }))}
              />
            </div>
          </div>

          <footer className={styles.editorFooter}>
            <div className={styles.footerLeft}>
              <span className={styles.stats}>{t("prompts.stats", stats)}</span>
              <Button
                variant="ghost"
                size="xs"
                aria-pressed={mono}
                className={mono ? styles.monoActive : undefined}
                onClick={toggleMono}
              >
                <Code2 size={13} strokeWidth={1.75} aria-hidden />
                <span>{t("prompts.monospace")}</span>
              </Button>
            </div>
            {canWrite && (
              <span className={styles.footerHint}>{t("prompts.hintSave", { mod })}</span>
            )}
          </footer>
        </form>
      ) : (
        <div className={styles.emptyWorkspace}>
          {errorText !== null && (
            <div className={styles.alertWrap}>
              <Alert tone="danger" title={errorText} />
            </div>
          )}
          <div className={styles.emptyCard}>
            <div className={styles.emptyIconBox} aria-hidden>
              <MessageSquareText size={24} strokeWidth={1.5} />
            </div>
            <h1 className={styles.emptyTitle}>
              {library.loading && !library.loaded ? t("prompts.loading") : t("prompts.empty")}
            </h1>
            {(!library.loading || library.loaded) && (
              <>
                <p className={styles.emptyDetail}>
                  {shortcutLabel === ""
                    ? t("prompts.emptyHintSimple")
                    : t("prompts.emptyHint", { shortcut: shortcutLabel })}
                </p>
                {canWrite && (
                  <Button variant="primary" size="md" onClick={() => guardAction({ type: "new" })}>
                    <Plus size={15} strokeWidth={2} aria-hidden />
                    {t("prompts.newPrompt")}
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </main>
  );

  return (
    <div className={styles.host} onKeyDown={onPageKeyDown}>
      {narrow ? (
        selection === null ? (
          sidebar
        ) : (
          main
        )
      ) : (
        <ShellLayout sidebar={sidebar}>{main}</ShellLayout>
      )}

      <Dialog
        open={pendingAction !== null}
        onOpenChange={(open) => {
          if (!open) setPendingAction(null);
        }}
        title={t("prompts.unsavedTitle")}
        description={t("prompts.unsavedDescription")}
      >
        <div className={styles.dialogActions}>
          <Button variant="ghost" onClick={() => setPendingAction(null)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              if (pendingAction !== null) executeAction(pendingAction);
            }}
          >
            {t("prompts.unsavedDiscard")}
          </Button>
          <Button
            variant="primary"
            disabled={saving || draft.content.trim() === ""}
            onClick={async () => {
              const target = pendingAction;
              const ok = await saveCurrent();
              if (ok && target !== null) executeAction(target);
            }}
          >
            {t("prompts.unsavedSave")}
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={contextDeleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setContextDeleteTarget(null);
        }}
        title={t("prompts.confirmDelete")}
        {...(contextDeleteTarget === null
          ? {}
          : { description: promptDisplayTitle(contextDeleteTarget, t("prompts.untitled")) })}
      >
        <div className={styles.dialogActions}>
          <Button variant="ghost" onClick={() => setContextDeleteTarget(null)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            disabled={deletingId !== null}
            onClick={() => {
              if (contextDeleteTarget !== null) void performDelete(contextDeleteTarget);
            }}
          >
            {t("prompts.delete")}
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={renameGroupDialog !== null}
        onOpenChange={(open) => {
          if (!open) setRenameGroupDialog(null);
        }}
        title={t("prompts.renameGroup")}
      >
        <form className={styles.renameForm} onSubmit={(event) => void submitRenameGroup(event)}>
          <input
            type="text"
            className={styles.dialogInput}
            value={renameGroupDialog?.value ?? ""}
            maxLength={80}
            autoFocus
            placeholder={t("prompts.renameGroupPlaceholder")}
            aria-label={t("prompts.renameGroup")}
            onChange={(event) =>
              setRenameGroupDialog((prev) =>
                prev === null ? null : { ...prev, value: event.target.value },
              )
            }
          />
          <div className={styles.dialogActions}>
            <Button variant="ghost" onClick={() => setRenameGroupDialog(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              type="submit"
              disabled={groupBusy || (renameGroupDialog?.value.trim() ?? "") === ""}
            >
              {t("prompts.save")}
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={clearGroupTarget !== null}
        onOpenChange={(open) => {
          if (!open) setClearGroupTarget(null);
        }}
        title={t("prompts.clearGroup")}
        {...(clearGroupTarget === null
          ? {}
          : { description: t("prompts.clearGroupDescription", { name: clearGroupTarget }) })}
      >
        <div className={styles.dialogActions}>
          <Button variant="ghost" onClick={() => setClearGroupTarget(null)}>
            {t("common.cancel")}
          </Button>
          <Button variant="danger" disabled={groupBusy} onClick={() => void confirmClearGroup()}>
            {t("prompts.clearGroup")}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
