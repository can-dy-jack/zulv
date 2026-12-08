import type { Attachment } from "@zulv/contracts";
import { ImageOff } from "lucide-react";
import { useEffect, useState } from "react";
import { attachmentDataUrl } from "./attachments.ts";
import styles from "./AttachmentThumbs.module.css";

function Thumb({ attachment }: { readonly attachment: Attachment }) {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void attachmentDataUrl(attachment.id).then((value) => live && setUrl(value));
    return () => {
      live = false;
    };
  }, [attachment.id]);
  return (
    <span className={styles.thumb} title={attachment.name} data-attachment={attachment.id}>
      {url === null ? (
        <ImageOff size={16} strokeWidth={1.75} className={styles.missing} aria-hidden />
      ) : url === undefined ? null : (
        <img src={url} alt={attachment.name} className={styles.image} />
      )}
    </span>
  );
}

/** 用户消息里随附的图片缩略图。 */
export function AttachmentThumbs({
  attachments,
}: {
  readonly attachments: ReadonlyArray<Attachment>;
}) {
  return (
    <span className={styles.row}>
      {attachments.map((attachment) => (
        <Thumb key={attachment.id} attachment={attachment} />
      ))}
    </span>
  );
}
