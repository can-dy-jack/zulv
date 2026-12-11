import type { Attachment, CheckpointFile, TurnItem } from "@zulv/contracts";
import { X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { isMacPlatform } from "../commands/shortcuts.ts";
import { AttachmentThumbs } from "../composer/AttachmentThumbs.tsx";
import { isSendKeyEvent, sendKeyLabel, useSendKey } from "../composer/sendKey.ts";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { RestoreFilesOption, useRestorePreview } from "./RewindDialog.tsx";
import styles from "./UserMessageEditor.module.css";

const MAX_HEIGHT = 320;

export interface EditedMessage {
  readonly text: string;
  readonly attachments: ReadonlyArray<Attachment>;
}

/**
 * 原地编辑一条用户消息(照 ChatGPT):发送 = 从这一轮重新开始,之后的回合丢弃;
 * 也可以在新对话里发送(复制这一轮之前的对话)。原来的图片可以去掉,这里不能加新的。
 */
export function UserMessageEditor({
  item,
  laterTurns,
  sharedDirectory,
  loadPreview,
  onCancel,
  onSend,
  onSendInNewThread,
}: {
  readonly item: TurnItem;
  readonly laterTurns: number;
  readonly sharedDirectory: boolean;
  readonly loadPreview: () => Promise<ReadonlyArray<CheckpointFile> | null>;
  readonly onCancel: () => void;
  readonly onSend: (message: EditedMessage, restoreFiles: boolean) => void;
  readonly onSendInNewThread: ((message: EditedMessage) => void) | null;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(item.text);
  const [attachments, setAttachments] = useState<ReadonlyArray<Attachment>>(item.attachments ?? []);
  const [restore, setRestore] = useState(false);
  const preview = useRestorePreview(loadPreview, true);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const sendKey = useSendKey();
  const mac = isMacPlatform();
  const empty = draft.trim() === "" && attachments.length === 0;
  const message = (): EditedMessage => ({ text: draft.trim(), attachments });

  useLayoutEffect(() => {
    const element = textarea.current;
    if (element === null) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`;
    element.style.overflowY = element.scrollHeight > MAX_HEIGHT ? "auto" : "hidden";
  }, [draft]);

  useLayoutEffect(() => {
    const element = textarea.current;
    if (element === null) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);

  const send = () => {
    if (!empty && preview !== undefined) onSend(message(), restore);
  };

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
    } else if (isSendKeyEvent(event.nativeEvent, sendKey, mac, draft)) {
      event.preventDefault();
      send();
    }
  }

  return (
    <div className={styles.editor} data-density="compact">
      {attachments.length > 0 && (
        <div className={styles.images}>
          {attachments.map((attachment) => (
            <span key={attachment.id} className={styles.image}>
              <AttachmentThumbs attachments={[attachment]} size="mini" />
              <Button
                variant="ghost"
                size="xs"
                icon
                className={styles.removeImage}
                aria-label={t("rewind.removeImage")}
                title={t("rewind.removeImage")}
                onClick={() =>
                  setAttachments((current) => current.filter((a) => a.id !== attachment.id))
                }
              >
                <X size={12} strokeWidth={2} aria-hidden />
              </Button>
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={textarea}
        className={styles.input}
        rows={1}
        aria-label={t("rewind.editLabel")}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className={styles.footer}>
        {laterTurns > 0 && (
          <p className={styles.hint}>{t("rewind.laterTurns", { count: laterTurns })}</p>
        )}
        <RestoreFilesOption
          preview={preview}
          checked={restore}
          onCheckedChange={setRestore}
          sharedDirectory={sharedDirectory}
        />
        <div className={styles.actions}>
          <Button size="sm" variant="ghost" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          {onSendInNewThread !== null && (
            <Button
              size="sm"
              variant="outline"
              disabled={empty}
              onClick={() => onSendInNewThread(message())}
            >
              {t("rewind.sendInNewThread")}
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            disabled={empty || preview === undefined}
            title={`${t("rewind.send")} (${sendKeyLabel(sendKey, mac, draft)})`}
            onClick={send}
          >
            {t("rewind.send")}
          </Button>
        </div>
      </div>
    </div>
  );
}
