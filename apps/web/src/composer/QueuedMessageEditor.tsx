import type { Attachment } from "@zulv/contracts";
import { X } from "lucide-react";
import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { isMacPlatform } from "../commands/shortcuts.ts";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { AttachmentThumbs } from "./AttachmentThumbs.tsx";
import { isMessageTooLong } from "./messageLimit.ts";
import { isSendKeyEvent, sendKeyLabel, useSendKey } from "./sendKey.ts";
import styles from "./QueuedMessageEditor.module.css";

const MAX_HEIGHT = 160;

export interface QueuedDraft {
  readonly text: string;
  readonly attachments: ReadonlyArray<Attachment>;
}

/**
 * 在排队区里原地改一条排队中的消息,保存后位置不变。原来的附件可以去掉,不能加新的(和编辑已发出的消息一致)。
 * 草稿由 Composer 持有:编辑到一半这条消息开始了,Composer 还能把改过的文字放回输入框。
 */
export function QueuedMessageEditor({
  index,
  value,
  onChange,
  onSave,
  onCancel,
}: {
  readonly index: number;
  readonly value: QueuedDraft;
  readonly onChange: (value: QueuedDraft) => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
}) {
  const { t } = useTranslation();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const sendKey = useSendKey();
  const mac = isMacPlatform();
  const empty = value.text.trim() === "";
  const tooLong = isMessageTooLong(value.text.trim());

  useLayoutEffect(() => {
    const element = textarea.current;
    if (element === null) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`;
    element.style.overflowY = element.scrollHeight > MAX_HEIGHT ? "auto" : "hidden";
  }, [value.text]);

  useLayoutEffect(() => {
    const element = textarea.current;
    if (element === null) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    } else if (isSendKeyEvent(event.nativeEvent, sendKey, mac, value.text)) {
      event.preventDefault();
      if (!empty && !tooLong) onSave();
    }
  }

  return (
    <div className={styles.editor} data-queued-editor>
      <span className={styles.label}>{t("composer.queued", { index })}</span>
      <div className={styles.body}>
        {value.attachments.length > 0 && (
          <div className={styles.images}>
            {value.attachments.map((attachment) => (
              <span key={attachment.id} className={styles.image}>
                <AttachmentThumbs attachments={[attachment]} size="mini" />
                <Button
                  variant="ghost"
                  size="xs"
                  icon
                  className={styles.removeImage}
                  aria-label={t("attach.remove")}
                  title={t("attach.remove")}
                  onClick={() =>
                    onChange({
                      ...value,
                      attachments: value.attachments.filter((a) => a.id !== attachment.id),
                    })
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
          aria-label={t("composer.editQueued")}
          value={value.text}
          onChange={(event) => onChange({ ...value, text: event.target.value })}
          onKeyDown={onKeyDown}
        />
        {tooLong && (
          <span className={styles.error} role="alert">
            {t("composer.tooLong")}
          </span>
        )}
        <div className={styles.actions}>
          <Button size="xs" variant="ghost" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button
            size="xs"
            variant="primary"
            disabled={empty || tooLong}
            title={`${t("composer.saveQueued")} (${sendKeyLabel(sendKey, mac, value.text)})`}
            onClick={onSave}
          >
            {t("composer.saveQueued")}
          </Button>
        </div>
      </div>
    </div>
  );
}
