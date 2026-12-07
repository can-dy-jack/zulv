import { ExternalLink } from "lucide-react";
import type { ComponentProps } from "react";
import styles from "./MarkdownLink.module.css";
import { Tooltip } from "../../ui/Tooltip.tsx";

type AnchorProps = Omit<ComponentProps<"a">, "href" | "target" | "rel"> & {
  readonly href: string | undefined;
};

const bare = (value: string) => value.replace(/^[a-z][a-z\d+.-]*:\/\//i, "").replace(/\/$/, "");

/** 链接文字本身就是地址(自动链接、`[https://x](https://x)`)时,悬停提示只会重复一遍。 */
const showsAddress = (children: unknown, href: string) =>
  typeof children === "string" && bare(children.trim()) === bare(href);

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

/** Markdown 里的外部链接:新标签打开,文字后带外链图标,悬停显示真实地址(防止"文字和地址对不上")。 */
export function ExternalAnchor({ href, children, ...props }: AnchorProps) {
  const anchor = (
    <a href={href} {...props} target="_blank" rel="noopener noreferrer">
      {children}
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
