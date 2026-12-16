import { useState } from "react";
import type { FileDiff } from "../panels/diffModel.ts";
import { DiffBody } from "../panels/DiffView.tsx";
import styles from "./AttemptsDialog.module.css";

/** 一个文件的 diff,默认折叠;展开了才渲染内容(统一视图)。 */
export function AttemptDiffFile({ file }: { readonly file: FileDiff }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className={styles.file}
      onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className={styles.fileHead}>
        <span className={styles.filePath}>
          {file.oldPath === null ? file.path : `${file.oldPath} → ${file.path}`}
        </span>
        <span className={styles.add}>+{file.additions}</span>
        <span className={styles.del}>−{file.deletions}</span>
      </summary>
      {open && <DiffBody file={file} mode="unified" />}
    </details>
  );
}
