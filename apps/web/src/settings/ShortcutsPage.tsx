import {
  ArrowLeft,
  ArrowRight,
  Command,
  CornerDownLeft,
  CornerDownRight,
  Cpu,
  Delete,
  ExternalLink,
  Globe,
  Keyboard,
  ListTodo,
  MessageSquareText,
  PanelLeft,
  PanelRight,
  RotateCcw,
  RotateCw,
  Search,
  Settings,
  SquarePen,
  Terminal,
  TextCursorInput,
  WrapText,
  X,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  formatShortcut,
  isMacPlatform,
  parseChord,
  shortcutController,
  SHORTCUTS,
  useShortcuts,
  type ShortcutId,
} from "../commands/shortcuts.ts";
import { useSendKey, type SendKey } from "../composer/sendKey.ts";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./ShortcutsPage.module.css";

type GroupId = "general" | "conversation" | "workspace" | "browser";

interface ShortcutEntry {
  readonly id: string;
  /** 可自定义录制的全局命令 id；缺省则为只读项（如发送键模式、内置浏览器快捷键）。 */
  readonly editableId?: ShortcutId;
  readonly label: string;
  /** 支持展示多组触发方式（例如多行模式下的 Enter / ⌘Enter）；空数组表示未设置。 */
  readonly chords: readonly string[];
  readonly icon: ReactNode;
}

interface ShortcutGroup {
  readonly id: GroupId;
  readonly title: string;
  readonly description?: string;
  readonly items: readonly ShortcutEntry[];
}

type RecordFeedback =
  | { readonly kind: "needMod" }
  | { readonly kind: "reserved"; readonly chord: string }
  | { readonly kind: "conflict"; readonly chord: string; readonly conflictId: ShortcutId };

const GENERAL_IDS: readonly ShortcutId[] = ["palette", "settings", "go-back", "go-forward"];
const CONVERSATION_IDS: readonly ShortcutId[] = [
  "new-thread",
  "focus-composer",
  "find-in-thread",
  "toggle-model-picker",
  "toggle-plan-mode",
  "toggle-prompt-library",
];
const WORKSPACE_IDS: readonly ShortcutId[] = [
  "toggle-sidebar",
  "toggle-right-panel",
  "toggle-terminal",
  "open-in-editor",
];

/** 浏览器标签页里(焦点在地址栏、工具栏或网页里)的快捷键,见 browser/browserKeys.ts。 */
const BROWSER_KEYS = [
  ["focus-address", "mod+l"],
  ["reload", "mod+r"],
  ["back", "mod+["],
  ["forward", "mod+]"],
] as const;

const KNOWN_IDS = new Set<ShortcutId>([...GENERAL_IDS, ...CONVERSATION_IDS, ...WORKSPACE_IDS]);

function iconForShortcut(id: string): ReactNode {
  const props = { size: 14, strokeWidth: 1.8, "aria-hidden": true as const };
  switch (id) {
    case "palette":
      return <Command {...props} />;
    case "settings":
      return <Settings {...props} />;
    case "go-back":
    case "browser:back":
      return <ArrowLeft {...props} />;
    case "go-forward":
    case "browser:forward":
      return <ArrowRight {...props} />;
    case "new-thread":
      return <SquarePen {...props} />;
    case "focus-composer":
      return <TextCursorInput {...props} />;
    case "find-in-thread":
      return <Search {...props} />;
    case "toggle-model-picker":
      return <Cpu {...props} />;
    case "toggle-plan-mode":
      return <ListTodo {...props} />;
    case "toggle-prompt-library":
      return <MessageSquareText {...props} />;
    case "send-message":
      return <CornerDownLeft {...props} />;
    case "alt-send-message":
      return <CornerDownRight {...props} />;
    case "insert-newline":
      return <WrapText {...props} />;
    case "toggle-sidebar":
      return <PanelLeft {...props} />;
    case "toggle-right-panel":
      return <PanelRight {...props} />;
    case "toggle-terminal":
      return <Terminal {...props} />;
    case "open-in-editor":
      return <ExternalLink {...props} />;
    case "browser:focus-address":
      return <Globe {...props} />;
    case "browser:reload":
      return <RotateCw {...props} />;
    default:
      return <Keyboard {...props} />;
  }
}

/** 将快捷键字符串拆成独立键帽文本，用于物理键帽渲染。 */
export function chordTokens(keys: string, mac: boolean): string[] {
  if (keys === "") return [];
  const chord = parseChord(keys);
  const tokens: string[] = [];
  if (chord.mod) tokens.push(mac ? "⌘" : "Ctrl");
  if (chord.shift) tokens.push(mac ? "⇧" : "Shift");
  if (chord.key === "enter") tokens.push(mac ? "↵" : "Enter");
  else tokens.push(chord.key.length === 1 ? chord.key.toUpperCase() : chord.key);
  return tokens;
}

const MODIFIER_KEYS = new Set(["Meta", "Control", "Shift", "Alt", "CapsLock"]);

/** 将按键事件归一化为与 SHORTCUTS 一致的键串（忽略纯修饰键与 Alt 组合）。 */
export function eventToChordString(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
  mac: boolean,
): string | null {
  const rawKey = event.key;
  if (MODIFIER_KEYS.has(rawKey) || event.altKey) return null;
  const mod = mac ? event.metaKey : event.ctrlKey;
  const wrongMod = mac ? event.ctrlKey : event.metaKey;
  if (wrongMod) return null;
  const key = rawKey.toLowerCase();
  if (!mod && !event.shiftKey && key !== "enter") return null;
  return [mod ? "mod" : null, event.shiftKey ? "shift" : null, key].filter(Boolean).join("+");
}

function sendChordsForMode(mode: SendKey): readonly string[] {
  switch (mode) {
    case "enter":
      return ["enter"];
    case "mod-enter-multiline":
      return ["enter", "mod+enter"];
    case "mod-enter":
      return ["mod+enter"];
  }
}

function KeycapChord({
  chords,
  mac,
  orSeparator,
}: {
  readonly chords: readonly string[];
  readonly mac: boolean;
  readonly orSeparator: string;
}) {
  return (
    <span className={styles.chordGroup}>
      {chords.map((keys, chordIndex) => {
        const tokens = chordTokens(keys, mac);
        return (
          <Fragment key={keys}>
            {chordIndex > 0 && <span className={styles.chordOr}>{orSeparator}</span>}
            <span className={styles.chord}>
              {tokens.map((token, idx) => (
                <Fragment key={`${keys}-${idx}-${token}`}>
                  {!mac && idx > 0 && (
                    <span className={styles.plus} aria-hidden>
                      +
                    </span>
                  )}
                  <kbd className={styles.keycap}>{token}</kbd>
                </Fragment>
              ))}
            </span>
          </Fragment>
        );
      })}
    </span>
  );
}

/** 快捷键设置与一览：支持点击键帽自定义录制、冲突提示与替换、单条/全部恢复默认，以及搜索与按键定位。 */
export function ShortcutsPage() {
  const { t } = useTranslation();
  const detectedMac = isMacPlatform();
  const [mac, setMac] = useState(detectedMac);
  const [query, setQuery] = useState("");
  const [capturing, setCapturing] = useState(false);
  const [capturedChord, setCapturedChord] = useState<string | null>(null);
  const [recordingId, setRecordingId] = useState<ShortcutId | null>(null);
  const [recordFeedback, setRecordFeedback] = useState<RecordFeedback | null>(null);
  const { overrides, bindings } = useShortcuts();
  const sendKey = useSendKey();
  const modifiedCount = Object.keys(overrides).length;

  // 搜索栏「按键定位」模式
  useEffect(() => {
    if (!capturing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setCapturing(false);
        return;
      }
      const chord = eventToChordString(event, detectedMac);
      if (chord === null) return;
      event.preventDefault();
      event.stopPropagation();
      setCapturedChord(chord);
      setQuery("");
      setCapturing(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [capturing, detectedMac]);

  // 单条快捷键「录制修改」模式
  useEffect(() => {
    if (recordingId === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (MODIFIER_KEYS.has(event.key)) return;
      event.preventDefault();
      event.stopPropagation();

      if (event.key === "Escape") {
        setRecordingId(null);
        setRecordFeedback(null);
        return;
      }

      const mod = detectedMac ? event.metaKey : event.ctrlKey;
      const wrongMod = detectedMac ? event.ctrlKey : event.metaKey;
      if (
        !mod &&
        !wrongMod &&
        !event.altKey &&
        (event.key === "Backspace" || event.key === "Delete")
      ) {
        shortcutController.setShortcut(recordingId, "");
        setRecordingId(null);
        setRecordFeedback(null);
        return;
      }

      const chord = eventToChordString(event, detectedMac);
      if (chord === null || !chord.startsWith("mod+")) {
        setRecordFeedback({ kind: "needMod" });
        return;
      }

      const result = shortcutController.setShortcut(recordingId, chord);
      if (result.ok) {
        setRecordingId(null);
        setRecordFeedback(null);
        return;
      }
      if (result.reason === "reserved") {
        setRecordFeedback({ kind: "reserved", chord });
      } else if (result.reason === "conflict") {
        setRecordFeedback({ kind: "conflict", chord, conflictId: result.conflictId });
      } else {
        setRecordFeedback({ kind: "needMod" });
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recordingId, detectedMac]);

  const groups = useMemo<readonly ShortcutGroup[]>(() => {
    const extraIds = (Object.keys(SHORTCUTS) as ShortcutId[]).filter((id) => !KNOWN_IDS.has(id));
    const toEntry = (id: ShortcutId): ShortcutEntry => {
      const keys = bindings[id];
      return {
        id,
        editableId: id,
        label: t(`shortcuts.${id}`),
        chords: keys === "" ? [] : [keys],
        icon: iconForShortcut(id),
      };
    };

    return [
      {
        id: "general",
        title: t("shortcuts.groups.general"),
        items: [...GENERAL_IDS, ...extraIds].map(toEntry),
      },
      {
        id: "conversation",
        title: t("shortcuts.groups.conversation"),
        items: [
          ...CONVERSATION_IDS.map(toEntry),
          {
            id: "send-message",
            label: t("shortcuts.composer.send"),
            chords: sendChordsForMode(sendKey),
            icon: iconForShortcut("send-message"),
          },
          {
            id: "insert-newline",
            label: t("shortcuts.composer.newline"),
            chords: ["shift+enter"],
            icon: iconForShortcut("insert-newline"),
          },
          {
            id: "alt-send-message",
            label: t("shortcuts.composer.altSend"),
            chords: ["mod+shift+enter"],
            icon: iconForShortcut("alt-send-message"),
          },
        ],
      },
      {
        id: "workspace",
        title: t("shortcuts.groups.workspace"),
        items: WORKSPACE_IDS.map(toEntry),
      },
      {
        id: "browser",
        title: t("shortcuts.browserTitle"),
        description: t("shortcuts.browserDescription"),
        items: BROWSER_KEYS.map(([id, keys]) => ({
          id: `browser:${id}`,
          label: t(`shortcuts.browser.${id}`),
          chords: [keys],
          icon: iconForShortcut(`browser:${id}`),
        })),
      },
    ];
  }, [t, bindings, sendKey]);

  const filteredGroups = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (capturedChord !== null) {
      return groups
        .map((group) => ({
          ...group,
          items: group.items.filter((item) => item.chords.includes(capturedChord)),
        }))
        .filter((group) => group.items.length > 0);
    }
    if (trimmed === "") return groups;
    return groups
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => {
          if (item.label.toLowerCase().includes(trimmed)) return true;
          if (group.title.toLowerCase().includes(trimmed)) return true;
          return item.chords.some((keys) => {
            const macText = formatShortcut(keys, true).toLowerCase();
            const winText = formatShortcut(keys, false).toLowerCase();
            const tokenText = chordTokens(keys, mac).join(" ").toLowerCase();
            return (
              keys.toLowerCase().includes(trimmed) ||
              macText.includes(trimmed) ||
              winText.includes(trimmed) ||
              tokenText.includes(trimmed)
            );
          });
        }),
      }))
      .filter((group) => group.items.length > 0);
  }, [groups, query, capturedChord, mac]);

  const orSeparator = t("shortcuts.or");
  const modLabel = detectedMac ? "⌘" : "Ctrl";

  return (
    <>
      <div className={styles.toolbarWrap}>
        <div className={styles.toolbar}>
          <div className={styles.searchBox} data-capturing={capturing ? "true" : undefined}>
            <Search size={14} strokeWidth={1.8} className={styles.searchIcon} aria-hidden />
            {capturedChord !== null ? (
              <div className={styles.captureChip} data-captured-chord={capturedChord}>
                <span>{t("shortcuts.matchedKey")}</span>
                <KeycapChord chords={[capturedChord]} mac={mac} orSeparator={orSeparator} />
              </div>
            ) : (
              <input
                type="text"
                className={styles.searchInput}
                value={query}
                readOnly={capturing}
                placeholder={
                  capturing
                    ? t("shortcuts.capturePrompt")
                    : t("shortcuts.searchPlaceholder", {
                        sample: formatShortcut(bindings.palette || SHORTCUTS.palette.keys, mac),
                      })
                }
                aria-label={t("shortcuts.searchLabel")}
                onChange={(event) => setQuery(event.target.value)}
              />
            )}
            {(query !== "" || capturedChord !== null) && (
              <button
                type="button"
                className={styles.iconBtn}
                aria-label={t("shortcuts.clearFilter")}
                onClick={() => {
                  setQuery("");
                  setCapturedChord(null);
                }}
              >
                <X size={13} strokeWidth={2} aria-hidden />
              </button>
            )}
            <button
              type="button"
              className={styles.captureBtn}
              aria-pressed={capturing}
              data-capture-toggle=""
              title={t("shortcuts.captureTitle")}
              onClick={() => {
                setRecordingId(null);
                setRecordFeedback(null);
                setCapturedChord(null);
                setCapturing((prev) => !prev);
              }}
            >
              <Keyboard size={13} strokeWidth={1.85} aria-hidden />
              <span>{capturing ? t("shortcuts.capturing") : t("shortcuts.capture")}</span>
            </button>
          </div>

          <div
            className={styles.platformSwitch}
            role="group"
            aria-label={t("shortcuts.platformLabel")}
            data-platform-switch=""
          >
            <button
              type="button"
              className={styles.platformBtn}
              aria-pressed={mac}
              onClick={() => setMac(true)}
            >
              macOS
            </button>
            <button
              type="button"
              className={styles.platformBtn}
              aria-pressed={!mac}
              onClick={() => setMac(false)}
            >
              Win / Linux
            </button>
          </div>

          {modifiedCount > 0 && (
            <Button
              size="sm"
              data-shortcuts-reset-all=""
              onClick={() => {
                shortcutController.resetAll();
                setRecordingId(null);
                setRecordFeedback(null);
              }}
            >
              {t("shortcuts.resetAll")}
            </Button>
          )}
        </div>

        <p className={styles.editHint}>{t("shortcuts.editHint")}</p>
      </div>

      {filteredGroups.length === 0 ? (
        <div className={styles.emptyCard} data-shortcuts-empty="">
          <Keyboard size={20} strokeWidth={1.6} aria-hidden />
          <span>{t("shortcuts.empty")}</span>
        </div>
      ) : (
        filteredGroups.map((group) => (
          <section key={group.id} className={styles.section} data-shortcut-group={group.id}>
            <div className={styles.sectionHead}>
              <div className={styles.sectionTitleRow}>
                <h3 className={styles.sectionTitle}>{group.title}</h3>
                <span className={styles.countBadge}>{group.items.length}</span>
              </div>
              {group.description !== undefined && (
                <p className={styles.sectionDesc}>{group.description}</p>
              )}
            </div>
            <div className={styles.card}>
              <div className={styles.grid}>
                {group.items.map((item) => {
                  const editableId = item.editableId;
                  const isRecording = editableId !== undefined && recordingId === editableId;
                  const isCustomized =
                    editableId !== undefined && overrides[editableId] !== undefined;
                  const rowFeedback = isRecording ? recordFeedback : null;

                  return (
                    <div
                      key={item.id}
                      className={styles.row}
                      data-shortcut-item={item.id}
                      data-customized={isCustomized ? "true" : undefined}
                      data-recording={isRecording ? "true" : undefined}
                      data-highlighted={capturedChord !== null ? "true" : undefined}
                    >
                      <div className={styles.rowMain}>
                        <div className={styles.rowLead}>
                          <span className={styles.rowIcon}>{item.icon}</span>
                          <span className={styles.rowTitleWrap}>
                            <span className={styles.rowTitle}>{item.label}</span>
                            {isCustomized && (
                              <span
                                className={styles.modifiedDot}
                                title={t("shortcuts.customized")}
                                aria-hidden
                              />
                            )}
                          </span>
                        </div>

                        <div className={styles.rowActions}>
                          {editableId !== undefined ? (
                            isRecording ? (
                              <span className={styles.recordingPill} data-recording-pill="">
                                <span className={styles.recordingText}>
                                  {t("shortcuts.recordingPrompt")}
                                </span>
                                <button
                                  type="button"
                                  className={styles.recordingAction}
                                  title={t("shortcuts.unbind")}
                                  aria-label={t("shortcuts.unbind")}
                                  onClick={() => {
                                    shortcutController.setShortcut(editableId, "");
                                    setRecordingId(null);
                                    setRecordFeedback(null);
                                  }}
                                >
                                  <Delete size={12} strokeWidth={2} aria-hidden />
                                </button>
                                <button
                                  type="button"
                                  className={styles.recordingAction}
                                  title={t("shortcuts.cancel")}
                                  aria-label={t("shortcuts.cancel")}
                                  onClick={() => {
                                    setRecordingId(null);
                                    setRecordFeedback(null);
                                  }}
                                >
                                  <X size={12} strokeWidth={2} aria-hidden />
                                </button>
                              </span>
                            ) : (
                              <>
                                {isCustomized && (
                                  <button
                                    type="button"
                                    className={styles.resetBtn}
                                    data-shortcut-reset={editableId}
                                    title={t("shortcuts.resetOne", {
                                      key: formatShortcut(SHORTCUTS[editableId].keys, mac),
                                    })}
                                    aria-label={t("shortcuts.resetOne", {
                                      key: formatShortcut(SHORTCUTS[editableId].keys, mac),
                                    })}
                                    onClick={() => shortcutController.resetShortcut(editableId)}
                                  >
                                    <RotateCcw size={12} strokeWidth={1.9} aria-hidden />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className={styles.keycapBtn}
                                  data-shortcut-edit={editableId}
                                  title={t("shortcuts.clickToEdit")}
                                  aria-label={t("shortcuts.editAria", { name: item.label })}
                                  onClick={() => {
                                    setCapturing(false);
                                    setRecordFeedback(null);
                                    setRecordingId(editableId);
                                  }}
                                >
                                  {item.chords.length > 0 ? (
                                    <KeycapChord
                                      chords={item.chords}
                                      mac={mac}
                                      orSeparator={orSeparator}
                                    />
                                  ) : (
                                    <span className={styles.unbound} data-shortcut-unbound="">
                                      {t("shortcuts.unbound")}
                                    </span>
                                  )}
                                </button>
                              </>
                            )
                          ) : (
                            <KeycapChord chords={item.chords} mac={mac} orSeparator={orSeparator} />
                          )}
                        </div>
                      </div>

                      {rowFeedback !== null && editableId !== undefined && (
                        <div className={styles.feedbackBar} role="alert">
                          <span>
                            {rowFeedback.kind === "needMod"
                              ? t("shortcuts.errors.needMod", { mod: modLabel })
                              : rowFeedback.kind === "reserved"
                                ? t("shortcuts.errors.reserved", {
                                    key: formatShortcut(rowFeedback.chord, mac),
                                  })
                                : t("shortcuts.errors.conflict", {
                                    key: formatShortcut(rowFeedback.chord, mac),
                                    target: t(`shortcuts.${rowFeedback.conflictId}`),
                                  })}
                          </span>
                          {rowFeedback.kind === "conflict" && (
                            <span className={styles.feedbackActions}>
                              <Button
                                size="xs"
                                onClick={() => {
                                  shortcutController.setShortcut(editableId, rowFeedback.chord, {
                                    replaceConflict: true,
                                  });
                                  setRecordingId(null);
                                  setRecordFeedback(null);
                                }}
                              >
                                {t("shortcuts.replace")}
                              </Button>
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() => setRecordFeedback(null)}
                              >
                                {t("shortcuts.cancel")}
                              </Button>
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        ))
      )}
    </>
  );
}
