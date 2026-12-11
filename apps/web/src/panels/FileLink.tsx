import { useContext, type ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { FileLinkContext, type FileTarget } from "./fileLinks.ts";
import styles from "./FileLink.module.css";

/**
 * 对话里一段可以点开文件的文字(照 Dispatch 的文件链接):点了在右侧面板的文件标签页里打开。
 * 外面没有 `FileLinkContext`(设置里的预览、只读连接)时原样显示 `children`。
 */
export function FileLink({
  target,
  children,
}: {
  readonly target: FileTarget;
  readonly children: ReactNode;
}) {
  const { t } = useTranslation();
  const links = useContext(FileLinkContext);
  if (links === null) return <>{children}</>;
  const label = target.line === null ? target.path : `${target.path}:${target.line}`;
  return (
    <button
      type="button"
      className={styles.link}
      title={t("fileView.open", { path: label })}
      data-file-link={label}
      onClick={(event) => {
        // 可能在可以点开的行里(工具行、折叠的回合)
        event.stopPropagation();
        links.open(target);
      }}
    >
      {children}
    </button>
  );
}
