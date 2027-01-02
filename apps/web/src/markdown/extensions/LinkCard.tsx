import type { LinkPreview } from "@zulv/contracts";
import { ExternalLink, PanelRight } from "lucide-react";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { useOpenInBuiltInBrowser } from "../../browser/browserLinks.ts";
import { webHost } from "../../browser/linkRouting.ts";
import { useTranslation } from "../../i18n/index.ts";
import { useScopes } from "../../state/hooks.ts";
import { connection } from "../../state/runtime.ts";
import { Button } from "../../ui/Button.tsx";
import { CopyIcon } from "../../ui/CopyIcon.tsx";
import { HoverCard } from "../../ui/HoverCard.tsx";
import { useCopied } from "../../ui/useCopied.ts";
import styles from "./LinkCard.module.css";
import { publicHostForLink } from "./linkFavicon.ts";

// 抓过的结果留到页面关掉,同一个链接再悬停不重新请求;请求本身失败(断线)的不记
const loaded = new Map<string, LinkPreview | null>();
const pending = new Map<string, Promise<LinkPreview | null>>();

function loadPreview(url: string): Promise<LinkPreview | null> {
  let request = pending.get(url);
  if (request === undefined) {
    request = connection.request("getLinkPreview", { url }).then(
      (preview) => {
        loaded.set(url, preview);
        pending.delete(url);
        return preview;
      },
      () => {
        pending.delete(url);
        return null;
      },
    );
    pending.set(url, request);
  }
  return request;
}

/** 地址:域名单独加重(URL.host 对国际化域名给的是 punycode,能识破仿冒),其余弱化。 */
function Address({ href }: { readonly href: string }) {
  try {
    const url = new URL(href);
    if (url.host === "") return <>{href}</>;
    const rest = `${url.pathname === "/" ? "" : url.pathname}${url.search}${url.hash}`;
    return (
      <>
        <span className={styles.dim}>{url.protocol}//</span>
        <span className={styles.host}>{url.host}</span>
        <span className={styles.dim}>{rest}</span>
      </>
    );
  } catch {
    return <>{href}</>;
  }
}

function ActionButton({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="xs"
      icon
      aria-label={label}
      title={label}
      onClick={(event: MouseEvent) => {
        // 卡片经 portal 渲染,React 事件仍会冒泡到链接所在的表头等处
        event.stopPropagation();
        onClick();
      }}
    >
      {children}
    </Button>
  );
}

/** 卡片内容,打开时才挂载:地址和操作按钮,公网网页再加服务端抓来的摘要。 */
function LinkCardContent({
  href,
  onLeave,
}: {
  readonly href: string;
  /** 链接已经打开,卡片该收起了。 */
  readonly onLeave: () => void;
}) {
  const { t } = useTranslation();
  const [copied, copy] = useCopied();
  const openBuiltIn = useOpenInBuiltInBrowser(href);
  const canWrite = useScopes().has("write");
  const wanted = canWrite && publicHostForLink(href) !== null;
  // undefined 是还在抓
  const [preview, setPreview] = useState(() => loaded.get(href));
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    void loadPreview(href).then((result) => {
      if (!cancelled) setPreview(result);
    });
    return () => {
      cancelled = true;
    };
  }, [href, wanted]);

  const label = copied ? t("common.copied") : t("common.copy");
  return (
    <>
      <div className={styles.addressRow}>
        <span className={styles.address}>
          <Address href={href} />
        </span>
        <div className={styles.actions}>
          <ActionButton label={label} onClick={() => copy(href)}>
            <CopyIcon copied={copied} size={13} />
          </ActionButton>
          {webHost(href) === null ? null : (
            <ActionButton
              label={t("browser.openExternal")}
              onClick={() => {
                window.open(href, "_blank", "noopener,noreferrer");
                onLeave();
              }}
            >
              <ExternalLink size={13} strokeWidth={1.75} aria-hidden />
            </ActionButton>
          )}
          {openBuiltIn === null ? null : (
            <ActionButton
              label={t("browser.openInternal")}
              onClick={() => {
                openBuiltIn();
                onLeave();
              }}
            >
              <PanelRight size={13} strokeWidth={1.75} aria-hidden />
            </ActionButton>
          )}
        </div>
      </div>
      {wanted && preview === undefined ? (
        <div className={styles.loading}>{t("common.loading")}</div>
      ) : null}
      {wanted && preview ? (
        <div className={styles.preview}>
          {preview.image !== undefined && !imageFailed ? (
            <img
              className={styles.image}
              src={preview.image}
              alt=""
              referrerPolicy="no-referrer"
              onError={() => setImageFailed(true)}
            />
          ) : null}
          {preview.siteName === undefined ? null : (
            <div className={styles.siteName}>{preview.siteName}</div>
          )}
          {preview.title === undefined ? null : <div className={styles.title}>{preview.title}</div>}
          {preview.description === undefined ? null : (
            <div className={styles.description}>{preview.description}</div>
          )}
        </div>
      ) : null}
    </>
  );
}

/** 悬停外链时弹出的卡片。`trigger` 是链接本身。 */
export function LinkCard({
  href,
  trigger,
}: {
  readonly href: string;
  readonly trigger: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <HoverCard open={open} onOpenChange={setOpen} trigger={trigger} align="start" variant="card">
      <LinkCardContent key={href} href={href} onLeave={() => setOpen(false)} />
    </HoverCard>
  );
}
