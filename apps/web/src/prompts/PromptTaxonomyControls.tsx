import { Check, ChevronDown, Folder, Hash, Plus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Popover } from "../ui/Popover.tsx";
import { cleanTagInput, type PromptFacetCount } from "./promptLibrary.ts";
import styles from "./PromptTaxonomyControls.module.css";

interface GroupPickerProps {
  readonly value: string;
  readonly groups: ReadonlyArray<PromptFacetCount>;
  readonly disabled?: boolean;
  readonly compact?: boolean;
  readonly onChange: (groupName: string) => void;
}

/** 分组选择器：可选已有分组、未分组，或直接输入名称现场创建新分组。 */
export function GroupPicker({
  value,
  groups,
  disabled = false,
  compact = false,
  onChange,
}: GroupPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setInput("");
      return;
    }
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const trimmed = input.trim();
  const needle = trimmed.toLowerCase();
  const filtered = useMemo(
    () =>
      needle === "" ? groups : groups.filter((group) => group.name.toLowerCase().includes(needle)),
    [groups, needle],
  );
  const exactExists = trimmed !== "" && groups.some((group) => group.name.toLowerCase() === needle);
  const canCreate = trimmed !== "" && trimmed.length <= 80 && !exactExists;

  function pick(next: string) {
    onChange(next);
    setOpen(false);
  }

  function onInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      return;
    }
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      if (canCreate) {
        pick(trimmed);
      } else if (filtered.length > 0) {
        pick(filtered[0]!.name);
      } else if (trimmed === "") {
        pick("");
      }
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!disabled) setOpen(next);
      }}
      align="start"
      side="bottom"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        inputRef.current?.focus();
      }}
      trigger={
        <button
          type="button"
          className={styles.groupTrigger}
          data-compact={compact || undefined}
          data-empty={value === "" || undefined}
          disabled={disabled}
          aria-label={t("prompts.groupLabel")}
          data-prompt-group-picker
        >
          <Folder size={compact ? 12 : 13} strokeWidth={1.75} aria-hidden />
          <span className={styles.groupTriggerText}>
            {value === "" ? t("prompts.ungrouped") : value}
          </span>
          {!disabled && (
            <ChevronDown size={11} strokeWidth={1.75} className={styles.chevron} aria-hidden />
          )}
        </button>
      }
    >
      <div className={styles.groupPopover}>
        <input
          ref={inputRef}
          type="text"
          className={styles.groupInput}
          value={input}
          maxLength={80}
          placeholder={t("prompts.groupInputPlaceholder")}
          aria-label={t("prompts.groupInputPlaceholder")}
          data-prompt-group-input
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={onInputKeyDown}
        />
        <div className={styles.groupOptions}>
          {needle === "" && (
            <button
              type="button"
              className={styles.groupOption}
              data-selected={value === "" || undefined}
              onClick={() => pick("")}
            >
              <span className={styles.groupOptionMuted}>{t("prompts.ungrouped")}</span>
              {value === "" && <Check size={13} strokeWidth={2} className={styles.check} />}
            </button>
          )}
          {filtered.map((group) => (
            <button
              key={group.name}
              type="button"
              className={styles.groupOption}
              data-selected={value === group.name || undefined}
              onClick={() => pick(group.name)}
            >
              <Folder size={13} strokeWidth={1.75} className={styles.optionIcon} aria-hidden />
              <span className={styles.groupOptionName}>{group.name}</span>
              <span className={styles.groupOptionCount}>{group.count}</span>
              {value === group.name && <Check size={13} strokeWidth={2} className={styles.check} />}
            </button>
          ))}
          {canCreate && (
            <button
              type="button"
              className={styles.groupCreateOption}
              data-prompt-group-create
              onClick={() => pick(trimmed)}
            >
              <Plus size={13} strokeWidth={2} aria-hidden />
              <span>{t("prompts.createGroupOption", { name: trimmed })}</span>
            </button>
          )}
        </div>
      </div>
    </Popover>
  );
}

interface TagEditorProps {
  readonly tags: ReadonlyArray<string>;
  readonly suggestions: ReadonlyArray<PromptFacetCount>;
  readonly disabled?: boolean;
  readonly compact?: boolean;
  readonly onChange: (tags: ReadonlyArray<string>) => void;
}

/** 行内标签编辑器：回车或逗号添加，退格删最后一个，聚焦时给出常用标签快捷补全。 */
export function TagEditor({
  tags,
  suggestions,
  disabled = false,
  compact = false,
  onChange,
}: TagEditorProps) {
  const { t } = useTranslation();
  const [input, setInput] = useState("");
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const selectedKeys = useMemo(() => new Set(tags.map((tag) => tag.toLowerCase())), [tags]);
  const needle = cleanTagInput(input).toLowerCase();
  const availableSuggestions = useMemo(
    () =>
      suggestions
        .filter((item) => {
          const key = item.name.toLowerCase();
          if (selectedKeys.has(key)) return false;
          return needle === "" || key.includes(needle);
        })
        .slice(0, 8),
    [suggestions, selectedKeys, needle],
  );

  function addTag(raw: string) {
    const clean = cleanTagInput(raw);
    if (clean === "" || clean.length > 40 || tags.length >= 20) return;
    if (selectedKeys.has(clean.toLowerCase())) {
      setInput("");
      return;
    }
    onChange([...tags, clean]);
    setInput("");
  }

  function removeTag(target: string) {
    onChange(tags.filter((tag) => tag !== target));
  }

  function onInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" || event.key === "," || event.key === "，") {
      if (input.trim() !== "") {
        event.preventDefault();
        event.stopPropagation();
        addTag(input);
      }
      return;
    }
    if (event.key === "Backspace" && input === "" && tags.length > 0) {
      event.preventDefault();
      onChange(tags.slice(0, -1));
    }
  }

  return (
    <div
      className={styles.tagEditor}
      data-compact={compact || undefined}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          if (input.trim() !== "") addTag(input);
          setFocused(false);
        }
      }}
    >
      <div className={styles.tagList}>
        {tags.map((tag) => (
          <span key={tag} className={styles.tagPill} data-prompt-tag-pill={tag}>
            <Hash size={10} strokeWidth={2} className={styles.hashIcon} aria-hidden />
            <span>{tag}</span>
            {!disabled && (
              <button
                type="button"
                className={styles.tagRemove}
                aria-label={t("prompts.removeTag", { tag })}
                onClick={() => removeTag(tag)}
              >
                <X size={10} strokeWidth={2} aria-hidden />
              </button>
            )}
          </span>
        ))}
        {!disabled && tags.length < 20 && (
          <input
            ref={inputRef}
            type="text"
            className={styles.tagInput}
            value={input}
            maxLength={40}
            placeholder={
              tags.length === 0 ? t("prompts.addTagPlaceholder") : t("prompts.addTagMore")
            }
            aria-label={t("prompts.tagsLabel")}
            data-prompt-tag-input
            onChange={(event) => {
              const next = event.target.value;
              if (next.includes(",") || next.includes("，")) {
                const parts = next.split(/[,，]/);
                for (const part of parts.slice(0, -1)) addTag(part);
                setInput(parts[parts.length - 1] ?? "");
              } else {
                setInput(next);
              }
            }}
            onKeyDown={onInputKeyDown}
          />
        )}
      </div>

      {!disabled && focused && availableSuggestions.length > 0 && (
        <div className={styles.suggestions} role="listbox" aria-label={t("prompts.tagSuggestions")}>
          {availableSuggestions.map((item) => (
            <button
              key={item.name}
              type="button"
              className={styles.suggestionChip}
              onMouseDown={(event) => {
                // 避免失焦先关闭建议条
                event.preventDefault();
                addTag(item.name);
                inputRef.current?.focus();
              }}
            >
              <Hash size={10} strokeWidth={2} aria-hidden />
              <span>{item.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
