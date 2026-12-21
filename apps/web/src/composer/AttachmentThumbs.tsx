import { isInlineImage, type Attachment } from "@zulv/contracts";
import { ImageOff } from "lucide-react";
import { useEffect, useState } from "react";
import { GalleryImage } from "../gallery/GalleryImage.tsx";
import { FileTypeIcon } from "./FileTypeIcon.tsx";
import { attachmentDataUrl, formatFileSize } from "./attachments.ts";
import styles from "./AttachmentThumbs.module.css";

export type ThumbSize = "mini" | "normal" | "large";

function Thumb({
  attachment,
  size,
}: {
  readonly attachment: Attachment;
  readonly size: ThumbSize;
}) {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void attachmentDataUrl(attachment.id).then((value) => live && setUrl(value));
    return () => {
      live = false;
    };
  }, [attachment.id]);
  return (
    <span
      className={styles.thumb}
      data-size={size}
      title={attachment.name}
      data-attachment={attachment.id}
    >
      {url === null ? (
        <ImageOff size={16} strokeWidth={1.75} className={styles.missing} aria-hidden />
      ) : url === undefined ? null : size === "mini" ? (
        <img src={url} alt={attachment.name} className={styles.image} />
      ) : (
        <GalleryImage src={url} alt={attachment.name} className={styles.image} />
      )}
    </span>
  );
}

/** 文件类附件:图标 + 名字和大小(排队区里只有图标)。本体不传到页面上。 */
function FileChip({
  attachment,
  size,
}: {
  readonly attachment: Attachment;
  readonly size: ThumbSize;
}) {
  return (
    <span
      className={styles.file}
      data-size={size}
      title={`${attachment.name} · ${formatFileSize(attachment.size)}`}
      data-attachment={attachment.id}
    >
      <FileTypeIcon name={attachment.name} className={styles.fileIcon} />
      {size !== "mini" && (
        <span className={styles.fileText}>
          <span className={styles.fileName}>{attachment.name}</span>
          <span className={styles.fileSize}>{formatFileSize(attachment.size)}</span>
        </span>
      )}
    </span>
  );
}

/** 消息里的附件:`normal` 用户消息里随附的,`large` agent 回传的,`mini` 排队区里的。图片是缩略图,文件是一张小卡片。 */
export function AttachmentThumbs({
  attachments,
  size = "normal",
  align = "start",
}: {
  readonly attachments: ReadonlyArray<Attachment>;
  readonly size?: ThumbSize;
  /** 换行时每行靠哪边排;用户消息只有附件时靠右。 */
  readonly align?: "start" | "end";
}) {
  return (
    <span className={styles.row} data-size={size} data-align={align}>
      {attachments.map((attachment) =>
        isInlineImage(attachment) ? (
          <Thumb key={attachment.id} attachment={attachment} size={size} />
        ) : (
          <FileChip key={attachment.id} attachment={attachment} size={size} />
        ),
      )}
    </span>
  );
}
