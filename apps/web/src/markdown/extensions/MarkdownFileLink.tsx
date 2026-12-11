import { useContext, type ComponentProps, type ReactNode } from "react";
import { FileLink } from "../../panels/FileLink.tsx";
import { FileLinkContext, fileTarget, hrefTarget } from "../../panels/fileLinks.ts";
import { ExternalAnchor } from "./MarkdownLink.tsx";

type AnchorProps = Omit<ComponentProps<"a">, "href"> & {
  readonly href: string | undefined;
  readonly node?: unknown;
};

/** 非锚点的链接:地址是工作目录里的文件(相对路径、`file://`)就在右侧面板打开,否则照旧当外链。 */
export function MarkdownAnchor({ node: _node, href, children, ...props }: AnchorProps) {
  const links = useContext(FileLinkContext);
  const target = links === null || href === undefined ? null : hrefTarget(href, links.cwd);
  if (target !== null) return <FileLink target={target}>{children}</FileLink>;
  return (
    <ExternalAnchor href={href} {...props}>
      {children}
    </ExternalAnchor>
  );
}

/**
 * `code`:行内代码里像文件路径的(`src/a.ts`、`a.ts:12`)可以点开;代码块里的 `code` 原样
 * (围栏代码的文字以换行结尾,或已经被高亮拆成了多段)。
 */
export function MarkdownCode({
  node: _node,
  children,
  className,
  ...props
}: ComponentProps<"code"> & { readonly node?: unknown; readonly children?: ReactNode }) {
  const links = useContext(FileLinkContext);
  const inline =
    typeof children === "string" && !children.endsWith("\n") && className === undefined;
  const target = links === null || !inline ? null : fileTarget(children, links.cwd);
  const code = (
    <code className={className} {...props}>
      {children}
    </code>
  );
  return target === null ? code : <FileLink target={target}>{code}</FileLink>;
}
