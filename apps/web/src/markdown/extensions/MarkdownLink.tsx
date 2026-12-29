import { ExternalLink } from "lucide-react";
import { Children, memo, useState, type ComponentProps, type ReactNode } from "react";
import {
  faviconUrlForHost,
  leadingExternalLinkTextLength,
  publicHostForLink,
} from "./linkFavicon.ts";
import styles from "./MarkdownLink.module.css";
import { Tooltip } from "../../ui/Tooltip.tsx";
import { useBrowserLinkOpener } from "../../browser/browserLinks.ts";

type AnchorProps = Omit<ComponentProps<"a">, "href" | "target" | "rel"> & {
  readonly href: string | undefined;
};

const bare = (value: string) => value.replace(/^[a-z][a-z\d+.-]*:\/\//i, "").replace(/\/$/, "");

/** 链接文字本身就是地址(自动链接、`[https://x](https://x)`)时,悬停提示只会重复一遍。 */
const showsAddress = (children: unknown, href: string) =>
  typeof children === "string" && bare(children.trim()) === bare(href);

const loadedFaviconHosts = new Set<string>();
const failedFaviconHosts = new Set<string>();

function brandIconForHost(host: string): ReactNode {
  if (host === "github.com" || host.endsWith(".github.com")) {
    return (
      <svg className={styles.brandIcon} viewBox="0 0 16 16" fill="currentColor" aria-hidden>
        <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
      </svg>
    );
  }
  if (host === "gitlab.com" || host.endsWith(".gitlab.com")) {
    return (
      <svg className={styles.brandIcon} viewBox="0 0 16 16" fill="currentColor" aria-hidden>
        <path d="m15.734 6.1-.022-.058L13.534.358a.57.57 0 0 0-.563-.356.58.58 0 0 0-.528.397l-1.47 4.5H5.026l-1.47-4.5A.58.58 0 0 0 3.028.002a.57.57 0 0 0-.563.356L.288 6.042l-.022.058a4.04 4.04 0 0 0 1.34 4.668l.008.006.02.015 3.314 2.482 1.639 1.24 1 .755a.67.67 0 0 0 .824 0l1-.755 1.639-1.24 3.334-2.497.008-.006a4.04 4.04 0 0 0 1.341-4.668Z" />
      </svg>
    );
  }
  return null;
}

/** 外链前置图标:常见代码平台用本地 SVG,其余公网域名取 Google favicon;加载失败或不可达时不显示任何兜底图标。 */
const LinkFavicon = memo(function LinkFavicon({ host }: { readonly host: string }) {
  const brand = brandIconForHost(host);
  const [status, setStatus] = useState<"pending" | "loaded" | "failed">(() =>
    failedFaviconHosts.has(host) ? "failed" : loadedFaviconHosts.has(host) ? "loaded" : "pending",
  );
  if (brand !== null) return brand;
  if (status === "failed" || failedFaviconHosts.has(host)) return null;
  const src = faviconUrlForHost(host);
  if (src === null) return null;
  return (
    <img
      src={src}
      alt=""
      aria-hidden
      data-link-icon
      draggable={false}
      className={status === "loaded" ? styles.favicon : styles.faviconPending}
      onLoad={(event) => {
        const img = event.currentTarget;
        // Google /s2/favicons 在找不到图标时(即使请求 sz=32)会返回 404 + 16x16 默认地球 PNG;
        // 浏览器仍会解码并触发 onLoad,这里按自然尺寸拦截掉,直接不显示图标
        if (img.naturalWidth <= 16 && img.naturalHeight <= 16) {
          failedFaviconHosts.add(host);
          setStatus("failed");
          return;
        }
        loadedFaviconHosts.add(host);
        setStatus("loaded");
      }}
      onError={() => {
        failedFaviconHosts.add(host);
        setStatus("failed");
      }}
    />
  );
});

/** 短标签(如 PR 编号)在窄表格列里保持完整,超过 16 字符的长词允许任意处折行。 */
function breakableText(text: string): ReactNode[] {
  return Array.from(text.matchAll(/\s+|\S+/g), ({ 0: word, index: start }) =>
    word.length <= 16 ? (
      word
    ) : (
      <span key={start} className={styles.wordBreak}>
        {word}
      </span>
    ),
  );
}

function ExternalLinkContent({
  host,
  children,
}: {
  readonly host: string | null;
  readonly children: ReactNode;
}) {
  if (host === null) return <>{children}</>;
  if (typeof children === "string" && children.length > 0) {
    const leadingLength = leadingExternalLinkTextLength(children);
    return (
      <>
        <span className={styles.leading}>
          <LinkFavicon key={host} host={host} />
          {children.slice(0, leadingLength)}
        </span>
        {breakableText(children.slice(leadingLength))}
      </>
    );
  }
  const childNodes = Children.toArray(children);
  const [firstChild, ...rest] = childNodes;
  if (typeof firstChild === "string" && firstChild.length > 0) {
    const leadingLength = leadingExternalLinkTextLength(firstChild);
    return (
      <>
        <span className={styles.leading}>
          <LinkFavicon key={host} host={host} />
          {firstChild.slice(0, leadingLength)}
        </span>
        {breakableText(firstChild.slice(leadingLength))}
        {rest}
      </>
    );
  }
  return (
    <>
      <LinkFavicon key={host} host={host} />
      {children}
    </>
  );
}

/** 悬停提示里的地址:域名单独加重(URL.host 对国际化域名给的是 punycode,能识破仿冒),其余弱化。 */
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

/**
 * Markdown 里的外部链接:新标签打开,公网域名在文字前带 favicon,文字后带外链图标,悬停显示真实地址(防止"文字和地址对不上")。
 * 线程页的桌面版里,本机/局域网地址在内置浏览器打开(见 browser/browserLinks.ts,⌘ 点击反过来)。
 */
export function ExternalAnchor({ href, children, className, onClick, ...props }: AnchorProps) {
  const host = publicHostForLink(href);
  const openInBrowser = useBrowserLinkOpener();
  const anchor = (
    <a
      href={href}
      {...props}
      className={className ? `${styles.link} ${className}` : styles.link}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || event.button !== 0 || href === undefined) return;
        if (openInBrowser(href, event.nativeEvent)) event.preventDefault();
      }}
    >
      <ExternalLinkContent host={host}>{children}</ExternalLinkContent>
      <ExternalLink className="md-external" size="1em" strokeWidth={2} aria-hidden />
    </a>
  );
  if (typeof href !== "string" || href === "" || showsAddress(children, href)) return anchor;
  return (
    <Tooltip trigger={anchor} side="top" align="start">
      <span className={styles.address}>
        <Address href={href} />
      </span>
    </Tooltip>
  );
}
