import type { PromptItem } from "@zulv/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowUpRight,
  BookmarkPlus,
  Check,
  ChevronDown,
  CornerDownLeft,
  Folder,
  Hash,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  X,
} from "lucide-react";
import MessageSquareText from "kubai-icons-react/line/icons/message-square-text";
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  formatShortcut,
  getShortcutKeys,
  isMacPlatform,
  matchesShortcut,
} from "../commands/shortcuts.ts";
import { useDateTimeFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import { useScopes } from "../state/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { CopyIcon } from "../ui/CopyIcon.tsx";
import { Menu, type MenuItem } from "../ui/Menu.tsx";
import { Popover } from "../ui/Popover.tsx";
import { useCopied } from "../ui/useCopied.ts";
import { HighlightedText } from "./HighlightedText.tsx";
import {
  countUngrouped,
  extractGroups,
  extractTags,
  filterPrompts,
  partitionPrompts,
  promptDisplayTitle,
  promptPreviewBody,
  promptStats,
  type PromptGroupFilter,
} from "./promptLibrary.ts";
import { usePromptLibrary } from "./promptStore.ts";
import { GroupPicker, TagEditor } from "./PromptTaxonomyControls.tsx";
import styles from "./PromptLibraryPopover.module.css";

type InlineEditor = null | {
  readonly id: string | null;
  readonly title: string;
  readonly content: string;
  readonly groupName: string;
  readonly tags: ReadonlyArray<string>;
  readonly pinned: boolean;
};

interface PromptLibraryPopoverProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly disabled: boolean;
  /** 当前输入框里的草稿，用于一键“暂存当前输入”。 */
  readonly draft?: string;
  /** 选中一条提示词插入到输入框。 */
  readonly onInsert: (content: string) => void;
  /** 浮层关闭时若要接管焦点（例如插入后将光标放回输入框）用这个。 */
  readonly onCloseAutoFocus?: (event: Event) => void;
}

/**
 * 输入框里的快捷提示词浮层：
 * 支持分组下拉与多标签快速过滤、左列分组列表、右列实时完整预览或就地快速新建/编辑。
 */
export function PromptLibraryPopover({
  open,
  onOpenChange,
  disabled,
  draft = "",
  onInsert,
  onCloseAutoFocus,
}: PromptLibraryPopoverProps) {
  const { t } = useTranslation();
  const { formatRelativeTime } = useDateTimeFormat();
  const navigate = useNavigate();
  const scopes = useScopes();
  const canWrite = scopes.has("write");
  const library = usePromptLibrary(open);
  const [copied, copy] = useCopied();
  const [query, setQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState<PromptGroupFilter>(null);
  const [selectedTags, setSelectedTags] = useState<ReadonlyArray<string>>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [editor, setEditor] = useState<InlineEditor>(null);
  const [saving, setSaving] = useState(false);
  const [stashing, setStashing] = useState<"idle" | "saving" | "saved">("idle");
  const [actionError, setActionError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const editorContentRef = useRef<HTMLTextAreaElement>(null);
  const stashTimer = useRef<number | null>(null);
  const itemRefs = useRef(new Map<string, HTMLDivElement>());

  const groups = useMemo(() => extractGroups(library.items), [library.items]);
  const ungroupedCount = useMemo(() => countUngrouped(library.items), [library.items]);
  const allTags = useMemo(() => extractTags(library.items), [library.items]);
  const scopedForTags = useMemo(
    () =>
      groupFilter === null
        ? library.items
        : library.items.filter((item) => item.groupName === groupFilter),
    [library.items, groupFilter],
  );
  const visibleTags = useMemo(() => {
    const facets = extractTags(scopedForTags);
    const known = new Set(facets.map((tag) => tag.name.toLowerCase()));
    const extra = selectedTags
      .filter((tag) => !known.has(tag.toLowerCase()))
      .map((name) => ({ name, count: 0 }));
    return [...extra, ...facets];
  }, [scopedForTags, selectedTags]);

  const filtered = useMemo(
    () =>
      filterPrompts(library.items, query, {
        group: groupFilter,
        tags: selectedTags,
      }),
    [library.items, query, groupFilter, selectedTags],
  );
  const selectedId =
    activeId !== null && filtered.some((item) => item.id === activeId)
      ? activeId
      : (filtered[0]?.id ?? null);
  const selectedItem = filtered.find((item) => item.id === selectedId) ?? null;

  const trimmedQuery = query.trim();
  const hasActiveFilters = groupFilter !== null || selectedTags.length > 0;
  const { pinned, others } = useMemo(() => partitionPrompts(filtered), [filtered]);
  const showGroups =
    trimmedQuery === "" && !hasActiveFilters && pinned.length > 0 && others.length > 0;
  const hasDraft = draft.trim() !== "";
  const isEditing = editor !== null;
  const isSplit = library.items.length > 0 || isEditing;
  const showTaxonomyBar = isSplit && (groups.length > 0 || visibleTags.length > 0);
  const errorText = actionError ?? (library.error !== null ? t("prompts.errorLoad") : null);

  useEffect(
    () => () => {
      if (stashTimer.current !== null) window.clearTimeout(stashTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!open) {
      setQuery("");
      setGroupFilter(null);
      setSelectedTags([]);
      setActiveId(null);
      setEditor(null);
      setActionError(null);
      setStashing("idle");
      return;
    }
    const frame = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const editorKey = editor === null ? null : (editor.id ?? "new");
  useEffect(() => {
    if (editorKey === null) return;
    const frame = requestAnimationFrame(() => {
      const el = editorContentRef.current;
      if (el === null) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
    return () => cancelAnimationFrame(frame);
  }, [editorKey]);

  useEffect(() => {
    if (selectedId === null) return;
    const node = itemRefs.current.get(selectedId);
    if (typeof node?.scrollIntoView === "function") node.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  function toggleTagFilter(tag: string) {
    const key = tag.toLowerCase();
    setSelectedTags((prev) =>
      prev.some((existing) => existing.toLowerCase() === key)
        ? prev.filter((existing) => existing.toLowerCase() !== key)
        : [...prev, tag],
    );
  }

  function clearFilters() {
    setQuery("");
    setGroupFilter(null);
    setSelectedTags([]);
    searchRef.current?.focus();
  }

  function selectAndInsert(item: PromptItem) {
    onInsert(item.content);
    onOpenChange(false);
    if (canWrite) void library.recordUse(item.id).catch(() => {});
  }

  function openManager(targetId?: string) {
    onOpenChange(false);
    void navigate({
      to: "/prompts",
      search: targetId === undefined ? {} : { id: targetId },
    });
  }

  function startCreate() {
    if (!canWrite) return;
    setActionError(null);
    setEditor({
      id: null,
      title: "",
      content: "",
      groupName: groupFilter ?? "",
      tags: [...selectedTags],
      pinned: false,
    });
  }

  function startEdit(item: PromptItem) {
    if (!canWrite) return;
    setActionError(null);
    setEditor({
      id: item.id,
      title: item.title,
      content: item.content,
      groupName: item.groupName,
      tags: [...item.tags],
      pinned: item.pinned,
    });
  }

  function closeInlineEditor() {
    setEditor(null);
    setActionError(null);
    requestAnimationFrame(() => searchRef.current?.focus());
  }

  async function saveInlineEditor(event?: FormEvent) {
    event?.preventDefault();
    if (!canWrite || editor === null || saving || editor.content.trim() === "") return;
    setSaving(true);
    setActionError(null);
    try {
      const saved =
        editor.id === null
          ? await library.create({
              title: editor.title,
              content: editor.content,
              groupName: editor.groupName,
              tags: editor.tags,
              pinned: editor.pinned,
            })
          : await library.update({
              id: editor.id,
              title: editor.title,
              content: editor.content,
              groupName: editor.groupName,
              tags: editor.tags,
              pinned: editor.pinned,
            });
      setActiveId(saved.id);
      setEditor(null);
      requestAnimationFrame(() => searchRef.current?.focus());
    } catch {
      setActionError(t("prompts.errorSave"));
    } finally {
      setSaving(false);
    }
  }

  async function stashCurrentDraft() {
    if (!canWrite || !hasDraft || stashing === "saving") return;
    setStashing("saving");
    setActionError(null);
    try {
      const created = await library.create({
        content: draft,
        ...(groupFilter !== null && groupFilter !== "" ? { groupName: groupFilter } : {}),
        ...(selectedTags.length > 0 ? { tags: selectedTags } : {}),
      });
      setActiveId(created.id);
      setQuery("");
      setEditor(null);
      setStashing("saved");
      if (stashTimer.current !== null) window.clearTimeout(stashTimer.current);
      stashTimer.current = window.setTimeout(() => setStashing("idle"), 1600);
    } catch {
      setStashing("idle");
      setActionError(t("prompts.errorSave"));
    }
  }

  async function togglePin(item: PromptItem) {
    if (!canWrite) return;
    setActionError(null);
    try {
      await library.update({ id: item.id, pinned: !item.pinned });
    } catch {
      setActionError(t("prompts.errorSave"));
    }
  }

  function onPanelKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const mac = isMacPlatform();
    if (matchesShortcut(event.nativeEvent, getShortcutKeys("toggle-prompt-library"), mac)) {
      event.preventDefault();
      onOpenChange(false);
      return;
    }
    if (isEditing) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeInlineEditor();
        return;
      }
      if (event.key === "Enter" && (mac ? event.metaKey : event.ctrlKey)) {
        event.preventDefault();
        void saveInlineEditor();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
      return;
    }
    if (event.key === "ArrowDown" && filtered.length > 0) {
      event.preventDefault();
      const index = filtered.findIndex((item) => item.id === selectedId);
      const next = filtered[(index + 1) % filtered.length]!;
      setActiveId(next.id);
      return;
    }
    if (event.key === "ArrowUp" && filtered.length > 0) {
      event.preventDefault();
      const index = filtered.findIndex((item) => item.id === selectedId);
      const next = filtered[(index - 1 + filtered.length) % filtered.length]!;
      setActiveId(next.id);
      return;
    }
    if (event.key === "Enter" && !event.nativeEvent.isComposing && selectedItem !== null) {
      if (event.target instanceof HTMLButtonElement) return;
      event.preventDefault();
      selectAndInsert(selectedItem);
    }
  }

  const mac = isMacPlatform();
  const mod = mac ? "⌘" : "Ctrl+";
  const shortcutLabel = formatShortcut(getShortcutKeys("toggle-prompt-library"), mac);
  const triggerTitle =
    shortcutLabel === "" ? t("prompts.select") : `${t("prompts.select")} (${shortcutLabel})`;

  const groupMenuItems: MenuItem[] = [
    {
      label: `${t("prompts.allGroups")} (${library.items.length})`,
      checked: groupFilter === null,
      onSelect: () => setGroupFilter(null),
    },
    ...groups.map((group) => ({
      label: `${group.name} (${group.count})`,
      icon: <Folder size={13} strokeWidth={1.75} aria-hidden />,
      checked: groupFilter === group.name,
      onSelect: () => setGroupFilter(group.name),
    })),
    ...(ungroupedCount > 0
      ? [
          {
            label: `${t("prompts.ungrouped")} (${ungroupedCount})`,
            checked: groupFilter === "",
            separatorBefore: true,
            onSelect: () => setGroupFilter(""),
          },
        ]
      : []),
  ];

  const groupFilterLabel =
    groupFilter === null
      ? t("prompts.allGroups")
      : groupFilter === ""
        ? t("prompts.ungrouped")
        : groupFilter;

  function renderRow(item: PromptItem) {
    const active = item.id === selectedId;
    const title = promptDisplayTitle(item, t("prompts.untitled"));
    const body = promptPreviewBody(item);
    const showGroupBadge = groupFilter === null && item.groupName !== "";
    const showBadges = showGroupBadge || item.tags.length > 0;
    return (
      <div
        key={item.id}
        ref={(node) => {
          if (node === null) itemRefs.current.delete(item.id);
          else itemRefs.current.set(item.id, node);
        }}
        role="option"
        aria-selected={active}
        className={styles.item}
        data-prompt-item={item.id}
        data-active={active || undefined}
        onMouseEnter={() => {
          if (!isEditing) setActiveId(item.id);
        }}
        onClick={() => {
          if (isEditing) {
            setActiveId(item.id);
            closeInlineEditor();
            return;
          }
          selectAndInsert(item);
        }}
      >
        <div className={styles.itemBody}>
          <div className={styles.itemTitleRow}>
            {item.pinned && (
              <Pin
                size={11}
                strokeWidth={2}
                className={styles.pinBadge}
                aria-label={t("prompts.pinned")}
              />
            )}
            <span className={styles.itemTitle}>
              <HighlightedText text={title} query={query} markClassName={styles.mark} />
            </span>
          </div>
          {body !== "" && (
            <span className={styles.itemPreview}>
              <HighlightedText text={body} query={query} markClassName={styles.mark} />
            </span>
          )}
          {showBadges && (
            <div className={styles.itemBadges}>
              {showGroupBadge && (
                <span className={styles.itemGroupBadge}>
                  <Folder size={10} strokeWidth={1.75} aria-hidden />
                  <span>{item.groupName}</span>
                </span>
              )}
              {item.tags.slice(0, 2).map((tag) => (
                <span key={tag} className={styles.itemTagBadge}>
                  #{tag}
                </span>
              ))}
              {item.tags.length > 2 && (
                <span className={styles.itemTagMore}>+{item.tags.length - 2}</span>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  const selectedStats = selectedItem === null ? null : promptStats(selectedItem.content);
  const selectedTitle =
    selectedItem === null ? "" : promptDisplayTitle(selectedItem, t("prompts.untitled"));

  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      side="top"
      align="end"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        searchRef.current?.focus();
      }}
      onEscapeKeyDown={(event) => {
        if (!isEditing) return;
        event.preventDefault();
        closeInlineEditor();
      }}
      {...(onCloseAutoFocus === undefined ? {} : { onCloseAutoFocus })}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          icon
          disabled={disabled}
          aria-label={t("prompts.select")}
          title={triggerTitle}
          data-composer-prompts
        >
          <MessageSquareText size={15} strokeWidth={1.75} trigger="auto" />
        </Button>
      }
    >
      <div
        className={styles.root}
        data-prompt-library
        data-split={isSplit || undefined}
        data-editing={isEditing || undefined}
        onKeyDown={onPanelKeyDown}
      >
        <div className={styles.header}>
          <Search size={14} strokeWidth={1.75} className={styles.searchIcon} aria-hidden />
          <input
            ref={searchRef}
            type="text"
            className={styles.searchInput}
            value={query}
            placeholder={t("prompts.searchPlaceholder")}
            aria-label={t("prompts.searchPlaceholder")}
            data-prompt-search
            onChange={(event) => {
              setQuery(event.target.value);
              if (isEditing) setEditor(null);
            }}
          />
          {query !== "" && (
            <Button
              variant="ghost"
              size="xs"
              icon
              aria-label={t("prompts.clearSearch")}
              title={t("prompts.clearSearch")}
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
            >
              <X size={13} strokeWidth={1.75} aria-hidden />
            </Button>
          )}
          <div className={styles.headerDivider} aria-hidden />
          <div className={styles.headerActions}>
            {canWrite && hasDraft && (
              <Button
                variant="ghost"
                size="xs"
                disabled={stashing === "saving"}
                aria-label={t("prompts.saveDraft")}
                title={
                  stashing === "saved" ? t("prompts.saveDraftSuccess") : t("prompts.saveDraft")
                }
                data-prompt-stash-draft
                onClick={() => void stashCurrentDraft()}
              >
                {stashing === "saved" ? (
                  <Check size={13} strokeWidth={2} className={styles.savedIcon} aria-hidden />
                ) : (
                  <BookmarkPlus size={13} strokeWidth={1.75} aria-hidden />
                )}
                <span>
                  {stashing === "saved" ? t("prompts.saveDraftSuccess") : t("prompts.saveDraft")}
                </span>
              </Button>
            )}
            {canWrite && (
              <Button
                variant="ghost"
                size="xs"
                icon
                aria-label={t("prompts.newPrompt")}
                title={t("prompts.newPrompt")}
                data-prompt-quick-new
                onClick={startCreate}
              >
                <Plus size={14} strokeWidth={2} aria-hidden />
              </Button>
            )}
            <Button
              variant="ghost"
              size="xs"
              aria-label={t("prompts.manage")}
              title={t("prompts.manage")}
              data-prompt-manage
              onClick={() => openManager(selectedItem?.id)}
            >
              <span>{t("prompts.manage")}</span>
              <ArrowUpRight size={12} strokeWidth={1.75} aria-hidden />
            </Button>
          </div>
        </div>

        {showTaxonomyBar && (
          <div className={styles.filterBar} data-prompt-filter-bar>
            {groups.length > 0 && (
              <Menu
                align="start"
                items={groupMenuItems}
                trigger={
                  <button
                    type="button"
                    className={styles.groupFilterBtn}
                    data-active={groupFilter !== null || undefined}
                    data-prompt-group-filter
                  >
                    <Folder size={12} strokeWidth={1.75} aria-hidden />
                    <span>{groupFilterLabel}</span>
                    <ChevronDown size={11} strokeWidth={1.75} aria-hidden />
                  </button>
                }
              />
            )}
            {visibleTags.length > 0 && (
              <div className={styles.tagStrip} role="group" aria-label={t("prompts.tagsHeading")}>
                {visibleTags.map((tag) => {
                  const active = selectedTags.some(
                    (selected) => selected.toLowerCase() === tag.name.toLowerCase(),
                  );
                  return (
                    <button
                      key={tag.name}
                      type="button"
                      className={styles.tagFilterChip}
                      aria-pressed={active}
                      data-prompt-tag-filter={tag.name}
                      onClick={() => toggleTagFilter(tag.name)}
                    >
                      <Hash size={10} strokeWidth={2} aria-hidden />
                      <span>{tag.name}</span>
                    </button>
                  );
                })}
              </div>
            )}
            {hasActiveFilters && (
              <Button
                variant="ghost"
                size="xs"
                icon
                aria-label={t("prompts.clearFilters")}
                title={t("prompts.clearFilters")}
                onClick={clearFilters}
              >
                <X size={12} strokeWidth={1.75} aria-hidden />
              </Button>
            )}
          </div>
        )}

        {errorText !== null && (
          <div className={styles.errorBanner} role="alert">
            {errorText}
          </div>
        )}

        {library.loading && !library.loaded ? (
          <div className={styles.emptyState}>{t("prompts.loading")}</div>
        ) : !isSplit ? (
          <div className={styles.emptyState}>
            <div className={styles.emptyBadge} aria-hidden>
              <MessageSquareText size={18} strokeWidth={1.6} trigger="none" />
            </div>
            <div className={styles.emptyTitle}>{t("prompts.empty")}</div>
            <p className={styles.emptyHint}>
              {shortcutLabel === ""
                ? t("prompts.emptyHintSimple")
                : t("prompts.emptyHint", { shortcut: shortcutLabel })}
            </p>
            {canWrite && (
              <div className={styles.emptyActions}>
                <Button size="sm" variant="primary" onClick={startCreate}>
                  <Plus size={14} strokeWidth={2} aria-hidden />
                  {t("prompts.newPrompt")}
                </Button>
                {hasDraft && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={stashing === "saving"}
                    onClick={() => void stashCurrentDraft()}
                  >
                    <BookmarkPlus size={14} strokeWidth={1.75} aria-hidden />
                    {t("prompts.saveDraft")}
                  </Button>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className={styles.body}>
            <div className={styles.listPane} role="listbox" aria-label={t("prompts.title")}>
              {filtered.length === 0 ? (
                <div className={styles.listEmpty}>
                  <span>
                    {trimmedQuery === "" && !hasActiveFilters
                      ? t("prompts.empty")
                      : t("prompts.noMatch")}
                  </span>
                  {(trimmedQuery !== "" || hasActiveFilters) && (
                    <Button variant="ghost" size="xs" onClick={clearFilters}>
                      {t("prompts.clearFilters")}
                    </Button>
                  )}
                </div>
              ) : showGroups ? (
                <>
                  <div className={styles.groupLabel}>{t("prompts.groupPinned")}</div>
                  {pinned.map(renderRow)}
                  <div className={styles.groupLabel}>{t("prompts.groupRecent")}</div>
                  {others.map(renderRow)}
                </>
              ) : (
                filtered.map(renderRow)
              )}
            </div>

            <div className={styles.detailPane}>
              {isEditing ? (
                <form className={styles.editorForm} onSubmit={saveInlineEditor}>
                  <div className={styles.editorTop}>
                    <button type="button" className={styles.editorBack} onClick={closeInlineEditor}>
                      <ArrowLeft size={13} strokeWidth={1.75} aria-hidden />
                      <span>
                        {editor.id === null
                          ? t("prompts.editorNewTitle")
                          : t("prompts.editorEditTitle")}
                      </span>
                    </button>
                  </div>
                  <input
                    type="text"
                    className={styles.editorTitleInput}
                    value={editor.title}
                    maxLength={200}
                    placeholder={t("prompts.titlePlaceholder")}
                    aria-label={t("prompts.titleLabel")}
                    data-prompt-title-input
                    onChange={(event) => setEditor({ ...editor, title: event.target.value })}
                  />
                  <div className={styles.editorTaxonomy}>
                    <GroupPicker
                      compact
                      value={editor.groupName}
                      groups={groups}
                      onChange={(groupName) => setEditor({ ...editor, groupName })}
                    />
                    <TagEditor
                      compact
                      tags={editor.tags}
                      suggestions={allTags}
                      onChange={(tags) => setEditor({ ...editor, tags })}
                    />
                  </div>
                  <textarea
                    ref={editorContentRef}
                    className={styles.editorContentInput}
                    value={editor.content}
                    placeholder={t("prompts.contentPlaceholder")}
                    aria-label={t("prompts.contentLabel")}
                    data-prompt-content-input
                    onChange={(event) => setEditor({ ...editor, content: event.target.value })}
                  />
                  <div className={styles.editorFooter}>
                    <Button
                      variant="ghost"
                      size="xs"
                      aria-pressed={editor.pinned}
                      className={editor.pinned ? styles.pinActive : undefined}
                      onClick={() => setEditor({ ...editor, pinned: !editor.pinned })}
                    >
                      <Pin size={12} strokeWidth={1.85} aria-hidden />
                      {editor.pinned ? t("prompts.pinned") : t("prompts.pin")}
                    </Button>
                    <div className={styles.editorFooterRight}>
                      <Button variant="ghost" size="xs" onClick={closeInlineEditor}>
                        {t("common.cancel")}
                      </Button>
                      <Button
                        variant="primary"
                        size="xs"
                        type="submit"
                        disabled={saving || editor.content.trim() === ""}
                        data-prompt-save
                      >
                        {t("prompts.save")}
                      </Button>
                    </div>
                  </div>
                </form>
              ) : selectedItem !== null ? (
                <>
                  <div className={styles.previewHead}>
                    <div className={styles.previewTitle}>{selectedTitle}</div>
                    {(selectedItem.groupName !== "" || selectedItem.tags.length > 0) && (
                      <div className={styles.previewTaxonomy}>
                        {selectedItem.groupName !== "" && (
                          <button
                            type="button"
                            className={styles.previewGroupChip}
                            onClick={() =>
                              setGroupFilter((prev) =>
                                prev === selectedItem.groupName ? null : selectedItem.groupName,
                              )
                            }
                          >
                            <Folder size={10} strokeWidth={1.75} aria-hidden />
                            <span>{selectedItem.groupName}</span>
                          </button>
                        )}
                        {selectedItem.tags.map((tag) => {
                          const active = selectedTags.some(
                            (selected) => selected.toLowerCase() === tag.toLowerCase(),
                          );
                          return (
                            <button
                              key={tag}
                              type="button"
                              className={styles.previewTagChip}
                              aria-pressed={active}
                              onClick={() => toggleTagFilter(tag)}
                            >
                              <Hash size={10} strokeWidth={2} aria-hidden />
                              <span>{tag}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                    <div className={styles.previewMeta}>
                      {selectedItem.useCount > 0 && (
                        <span>{t("prompts.useCount", { count: selectedItem.useCount })}</span>
                      )}
                      <span>
                        {selectedItem.lastUsedAt !== null
                          ? t("prompts.lastUsed", {
                              time: formatRelativeTime(selectedItem.lastUsedAt),
                            })
                          : t("prompts.updatedAt", {
                              time: formatRelativeTime(selectedItem.updatedAt),
                            })}
                      </span>
                      {selectedStats !== null && <span>{t("prompts.stats", selectedStats)}</span>}
                    </div>
                  </div>
                  <div className={styles.previewContent} data-prompt-preview>
                    <HighlightedText
                      text={selectedItem.content}
                      query={query}
                      markClassName={styles.mark}
                    />
                  </div>
                  <div className={styles.previewFooter}>
                    <div className={styles.previewTools}>
                      {canWrite && (
                        <Button
                          variant="ghost"
                          size="xs"
                          icon
                          aria-label={selectedItem.pinned ? t("prompts.unpin") : t("prompts.pin")}
                          title={selectedItem.pinned ? t("prompts.unpin") : t("prompts.pin")}
                          className={selectedItem.pinned ? styles.pinActive : undefined}
                          onClick={() => void togglePin(selectedItem)}
                        >
                          {selectedItem.pinned ? (
                            <PinOff size={13} strokeWidth={1.75} aria-hidden />
                          ) : (
                            <Pin size={13} strokeWidth={1.75} aria-hidden />
                          )}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="xs"
                        icon
                        aria-label={t("common.copy")}
                        title={copied ? t("common.copied") : t("common.copy")}
                        onClick={() => copy(selectedItem.content)}
                      >
                        <CopyIcon copied={copied} size={13} />
                      </Button>
                      {canWrite && (
                        <Button
                          variant="ghost"
                          size="xs"
                          icon
                          aria-label={t("prompts.edit")}
                          title={t("prompts.edit")}
                          onClick={() => startEdit(selectedItem)}
                        >
                          <Pencil size={13} strokeWidth={1.75} aria-hidden />
                        </Button>
                      )}
                    </div>
                    <Button
                      variant="primary"
                      size="xs"
                      data-prompt-insert
                      onClick={() => selectAndInsert(selectedItem)}
                    >
                      <span>{t("prompts.insert")}</span>
                      <CornerDownLeft size={12} strokeWidth={2} aria-hidden />
                    </Button>
                  </div>
                </>
              ) : (
                <div className={styles.previewEmpty}>{t("prompts.noMatch")}</div>
              )}
            </div>
          </div>
        )}

        <div className={styles.footer}>
          <span>
            {isEditing
              ? `${t("prompts.hintSave", { mod })} · ${t("prompts.back")}`
              : `${t("prompts.hintNavigate")} · ${t("prompts.hintEsc")}`}
          </span>
          {shortcutLabel !== "" && <kbd className={styles.kbd}>{shortcutLabel}</kbd>}
        </div>
      </div>
    </Popover>
  );
}
