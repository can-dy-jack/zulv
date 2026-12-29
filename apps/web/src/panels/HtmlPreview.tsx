import { RpcRequestError } from "@zulv/client-runtime/connection";
import { useEffect, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./FileView.module.css";

type Opened =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly url: string; readonly external: boolean };

interface HtmlPreviewProps {
  readonly threadId: string;
  readonly path: string;
  /** 许不许页面加载 https 资源。 */
  readonly network: boolean;
  readonly onAllowNetwork: () => void;
}

/**
 * HTML 文件的预览:服务端给一个同源地址(响应头带 CSP sandbox),放进沙箱 iframe。
 * 刷新靠换 `key` 重新挂载。
 */
export function HtmlPreview({ threadId, path, network, onAllowNetwork }: HtmlPreviewProps) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState<Opened>({ status: "loading" });
  useEffect(() => {
    let live = true;
    connection.request("openHtmlPreview", { threadId, path, network }).then(
      ({ url, external }) => live && setOpened({ status: "ready", url, external }),
      (reason: unknown) => {
        if (!live) return;
        const code = reason instanceof RpcRequestError ? reason.code : null;
        setOpened({
          status: "error",
          message:
            code === "not_found"
              ? t("fileView.notFound")
              : code === "invalid"
                ? t("fileView.previewUnavailable")
                : errorText(reason),
        });
      },
    );
    return () => {
      live = false;
    };
  }, [threadId, path, network, t]);

  if (opened.status === "loading") return <p className={styles.message}>{t("fileView.loading")}</p>;
  if (opened.status === "error")
    return (
      <p className={styles.message} role="alert">
        {opened.message}
      </p>
    );
  return (
    <>
      {opened.external && !network && (
        <div className={`${styles.notice} ${styles.blocked}`}>
          <span>{t("fileView.previewBlocked")}</span>
          <Button variant="ghost" size="xs" onClick={onAllowNetwork}>
            {t("fileView.previewAllowNetwork")}
          </Button>
        </div>
      )}
      <iframe
        className={styles.frame}
        title={path}
        src={opened.url}
        // 别加 allow-same-origin:页面会和 zulv 同源
        sandbox="allow-scripts allow-forms"
        allow="clipboard-write"
        referrerPolicy="no-referrer"
      />
    </>
  );
}
