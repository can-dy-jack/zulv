import type { EditorInfo } from "@zulv/contracts";
import Code from "kubai-icons-react/line/icons/code";
import Folder from "kubai-icons-react/line/icons/folder";
import SquareTerminal from "kubai-icons-react/line/icons/square-terminal";
import { ChevronDown, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { useCommands } from "../commands/registry.ts";
import { isMacPlatform, useShortcuts, withShortcutHint } from "../commands/shortcuts.ts";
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
    return (
      <img
        className={styles.appIcon}
        src={editor.icon}
        width={size}
        height={size}
        draggable={false}
        alt=""
      />
    );
  const Icon =
    editor.kind === "file-manager" ? Folder : editor.kind === "terminal" ? SquareTerminal : Code;
  return <Icon size={size - 4} className={styles.fallback} strokeWidth={1.75} trigger="auto" />;
}

/**
 * 右上角的"在编辑器中打开"(类似 Codex 的 Open 按钮):左边一半用上次的应用
 * 打开线程目录(⌘O),右边的箭头列出这台电脑上装了的编辑器、文件管理器和终端,选了就用它打开并记住。
 * 应用开在服务端那台电脑上,所以只有网页和服务端在同一台电脑上(`localClient`)时才显示。
 */
export function OpenInButton({ threadId }: { readonly threadId: string }) {
  const { t } = useTranslation();
  const mac = isMacPlatform();
  const { bindings: shortcuts } = useShortcuts();
  const local = useServerInfo()?.localClient === true;
  const [editors, setEditors] = useState<ReadonlyArray<EditorInfo> | null>(null);
  const [last, setLast] = useState(readLastEditor);
  const [menuOpen, setMenuOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => {
    connection.request("listEditors").then(
      (result) => setEditors(result.editors),
      () => setEditors((current) => current ?? []),
    );
  };
  useEffect(() => {
    if (local) refresh();
  }, [local]);
  useEffect(() => {
    if (error === null) return;
    const timer = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(timer);
  }, [error]);

  const nameOf = (editor: EditorInfo) =>
    editor.kind === "file-manager"
      ? t(`openIn.fileManager.${editor.fileManager ?? "files"}`)
      : editor.label;
  const preferred = editors === null ? undefined : pickEditor(editors, last);

  const open = (editor: EditorInfo) => {
    if (opening) return;
    setMenuOpen(false);
    setOpening(true);
    setError(null);
    connection
      .request("openInEditor", { threadId, editorId: editor.id })
      .then(() => {
        rememberEditor(editor.id);
        setLast(editor.id);
      })
      .catch((reason: unknown) => setError(errorText(reason)))
      .finally(() => setOpening(false));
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
  const mainLabel =
    preferred === undefined
      ? editors === null
        ? t("openIn.open")
        : t("openIn.none")
      : withShortcutHint(
          t("openIn.openIn", { name: nameOf(preferred) }),
          shortcuts["open-in-editor"],
          mac,
        );

  return (
    <div className={styles.root} data-open-in aria-busy={opening}>
      <Tooltip
        side="bottom"
        trigger={
          <span className={styles.slot}>
            <Button
              variant="ghost"
              icon
              aria-label={mainLabel}
              disabled={preferred === undefined}
              aria-disabled={opening || undefined}
              onClick={() => preferred !== undefined && open(preferred)}
              data-open-in-main
            >
              {preferred === undefined ? (
                <Code size={16} strokeWidth={1.75} trigger="auto" />
              ) : (
                <EditorIcon editor={preferred} size={20} />
              )}
            </Button>
          </span>
        }
      >
        {mainLabel}
      </Tooltip>
      <Menu
        align="end"
        className={styles.menu ?? ""}
        modal={false}
        open={menuOpen}
        onOpenChange={(next) => {
          if (next && opening) return;
          setMenuOpen(next);
          if (next) refresh();
        }}
        items={
          editors === null || editors.length === 0
            ? [
                {
                  label: editors === null ? t("common.loading") : t("openIn.none"),
                  disabled: true,
                  onSelect: () => {},
                },
              ]
            : editors.map((editor, index) => ({
                label: nameOf(editor),
                icon: <EditorIcon editor={editor} size={22} />,
                checked: editor.id === preferred?.id,
                separatorBefore: index > 0 && editor.kind !== editors[index - 1]!.kind,
                onSelect: () => open(editor),
              }))
        }
        trigger={
          <Button
            variant="ghost"
            icon
            className={styles.choose}
            aria-label={t("openIn.choose")}
            aria-disabled={opening || undefined}
            title={t("openIn.choose")}
            data-open-in-menu
          >
            {opening ? (
              <LoaderCircle className={styles.spinner} size={12} aria-hidden />
            ) : (
              <ChevronDown size={12} strokeWidth={2} aria-hidden />
            )}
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
