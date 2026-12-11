import type { EditorInfo } from "@zulv/contracts";
import { ChevronDown, Code, Folder, SquareTerminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useCommands } from "../commands/registry.ts";
import { formatShortcut, isMacPlatform, SHORTCUTS } from "../commands/shortcuts.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { useServerInfo } from "../state/hooks.ts";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { Menu } from "../ui/Menu.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { pickEditor, readLastEditor, rememberEditor } from "./openIn.ts";
import styles from "./OpenInButton.module.css";

function EditorIcon({ editor, size }: { readonly editor: EditorInfo; readonly size: number }) {
  if (editor.icon !== null)
    return <img className={styles.appIcon} src={editor.icon} width={size} height={size} alt="" />;
  const Icon =
    editor.kind === "file-manager" ? Folder : editor.kind === "terminal" ? SquareTerminal : Code;
  return <Icon size={size} strokeWidth={1.75} aria-hidden />;
}

/**
 * 右上角的"在编辑器中打开"(照 Codex 的 Open 按钮 / Dispatch 的 OpenInPicker):左边一半用上次的应用
 * 打开线程目录(⌘O),右边的箭头列出这台电脑上装了的编辑器、文件管理器和终端,选了就用它打开并记住。
 * 应用开在服务端那台电脑上,所以只有网页和服务端在同一台电脑上(`localClient`)时才显示。
 */
export function OpenInButton({ threadId }: { readonly threadId: string }) {
  const { t } = useTranslation();
  const mac = isMacPlatform();
  const local = useServerInfo()?.localClient === true;
  const [editors, setEditors] = useState<ReadonlyArray<EditorInfo> | null>(null);
  const [last, setLast] = useState(readLastEditor);
  const [error, setError] = useState<string | null>(null);
  const errorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = () => {
    connection.request("listEditors").then(
      (result) => setEditors(result.editors),
      () => setEditors((current) => current ?? []),
    );
  };
  useEffect(() => {
    if (local) refresh();
  }, [local]);
  useEffect(
    () => () => {
      if (errorTimer.current !== null) clearTimeout(errorTimer.current);
    },
    [],
  );

  const nameOf = (editor: EditorInfo) =>
    editor.kind === "file-manager"
      ? t(`openIn.fileManager.${editor.fileManager ?? "files"}`)
      : editor.label;
  const preferred = editors === null ? undefined : pickEditor(editors, last);

  const open = (editor: EditorInfo) => {
    rememberEditor(editor.id);
    setLast(editor.id);
    setError(null);
    connection
      .request("openInEditor", { threadId, editorId: editor.id })
      .catch((reason: unknown) => {
        setError(errorText(reason));
        if (errorTimer.current !== null) clearTimeout(errorTimer.current);
        errorTimer.current = setTimeout(() => setError(null), 6000);
      });
  };

  useCommands([
    {
      id: "open-in-editor",
      title:
        preferred === undefined
          ? t("openIn.open")
          : t("openIn.openIn", { name: nameOf(preferred) }),
      group: t("groups.thread"),
      enabled: local && preferred !== undefined,
      run: () => preferred !== undefined && open(preferred),
    },
  ]);

  if (!local) return null;
  const shortcut = formatShortcut(SHORTCUTS["open-in-editor"].keys, mac);
  const mainLabel =
    preferred === undefined
      ? editors === null
        ? t("openIn.open")
        : t("openIn.none")
      : `${t("openIn.openIn", { name: nameOf(preferred) })} (${shortcut})`;

  return (
    <div className={styles.root} data-open-in>
      <Tooltip
        side="bottom"
        trigger={
          <span className={styles.slot}>
            <Button
              variant="ghost"
              icon
              aria-label={mainLabel}
              disabled={preferred === undefined}
              onClick={() => preferred !== undefined && open(preferred)}
              data-open-in-main
            >
              {preferred === undefined ? (
                <Code size={16} strokeWidth={1.75} aria-hidden />
              ) : (
                <EditorIcon editor={preferred} size={18} />
              )}
            </Button>
          </span>
        }
      >
        {mainLabel}
      </Tooltip>
      <Menu
        align="end"
        onOpenChange={(next) => next && refresh()}
        items={
          editors === null || editors.length === 0
            ? [{ label: t("openIn.none"), disabled: true, onSelect: () => {} }]
            : editors.map((editor, index) => ({
                label: nameOf(editor),
                icon: <EditorIcon editor={editor} size={16} />,
                checked: editor.id === preferred?.id,
                separatorBefore: index > 0 && editor.kind !== editors[index - 1]!.kind,
                onSelect: () => open(editor),
              }))
        }
        trigger={
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("openIn.choose")}
            title={t("openIn.choose")}
            data-open-in-menu
          >
            <ChevronDown size={12} strokeWidth={2} aria-hidden />
          </Button>
        }
      />
      {error !== null && (
        <div className={styles.error} role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
