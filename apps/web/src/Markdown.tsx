import {
  Info,
  Lightbulb,
  MessageSquareWarning,
  OctagonAlert,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { memo, useEffect, useId, useMemo, useState, type ComponentProps } from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { CodeBlock } from "./CodeBlock.tsx";
import { FootnoteRef } from "./FootnotePreview.tsx";
import { useTranslation } from "./i18n/index.ts";
import { splitMarkdownBlocks } from "./markdownBlocks.ts";
import { MarkdownBlockContext } from "./markdownContext.ts";
import { isCalloutType, remarkCallouts, type CalloutType } from "./remarkCallouts.ts";
import { remarkHtmlSubset } from "./remarkHtmlSubset.ts";
import { remarkInlineExtras } from "./remarkInlineExtras.ts";

const remarkPlugins = [remarkGfm, remarkHtmlSubset, remarkInlineExtras, remarkCallouts];
// 只高亮标了语言的围栏代码块;不自动猜测语言,未知语言原样显示。
const rehypePlugins: NonNullable<Options["rehypePlugins"]> = [
  [rehypeHighlight, { detect: false, ignoreMissing: true }],
];

// 原始 HTML 不会被渲染(react-markdown 默认转义),只有 remarkHtmlSubset 放行的白名单标签例外。外部链接新标签打开;纯锚点(#fn-1 脚注跳转)
// 不加 target,走浏览器默认的页内滚动。
const components: Components = {
  pre: CodeBlock,
  blockquote: Blockquote,
  a: ({ node: _node, href, ...props }) =>
    typeof href === "string" && href.startsWith("#") ? (
      "data-footnote-ref" in props ? (
        <FootnoteRef href={href} {...props} />
      ) : (
        <a href={href} {...props} />
      )
    ) : (
      <a href={href} {...props} target="_blank" rel="noopener noreferrer" />
    ),
  img: ({ src, alt }) => <MarkdownImage src={src} alt={alt} />,
};

const CALLOUT_ICONS: Record<CalloutType, LucideIcon> = {
  note: Info,
  tip: Lightbulb,
  important: MessageSquareWarning,
  warning: TriangleAlert,
  caution: OctagonAlert,
};

/** 普通引用块;带 data-callout(见 remarkCallouts)的渲染成提示块:图标 + 随语言变的标题 + 正文。 */
function Blockquote({
  node: _node,
  children,
  ...props
}: ComponentProps<"blockquote"> & { node?: unknown }) {
  const { t } = useTranslation();
  const type = (props as { "data-callout"?: unknown })["data-callout"];
  if (!isCalloutType(type)) return <blockquote {...props}>{children}</blockquote>;
  const Icon = CALLOUT_ICONS[type];
  return (
    <div className="callout" data-callout={type} role="note">
      <div className="callout-title">
        <Icon size={14} strokeWidth={1.75} aria-hidden />
        {t(`markdown.callout.${type}`)}
      </div>
      {children}
    </div>
  );
}

/**
 * 对话里的图片:CSP 的 img-src 只放行 'self' / data: / https / 本地 http,react-markdown 的
 * url 转换再把 javascript: 这类危险协议清成空串。加载懒加载、不发 referrer(避免泄漏页面地址);
 * 地址为空或加载失败时退回 alt 文案占位。
 */
function MarkdownImage({
  src,
  alt,
}: {
  readonly src: string | undefined;
  readonly alt: string | undefined;
}) {
  const [failed, setFailed] = useState(false);
  if (typeof src !== "string" || src === "" || failed)
    return <span className="md-image-alt">{alt ?? ""}</span>;
  return (
    <img
      src={src}
      alt={alt ?? ""}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

// 一块 Markdown 一个 memo:流式输出时前面的块 props 不变,只有最后一块重新解析、重新高亮。
export const MarkdownBlock = memo(function MarkdownBlock({
  text,
  live,
  idPrefix,
}: {
  readonly text: string;
  readonly live: boolean;
  /** 脚注锚点 id 的前缀;同一页面有多条消息时靠它避免 id 重复。 */
  readonly idPrefix: string;
}) {
  const { t } = useTranslation();
  const context = useMemo(() => ({ text, live }), [text, live]);
  const remarkRehypeOptions = useMemo<NonNullable<Options["remarkRehypeOptions"]>>(
    () => ({
      clobberPrefix: idPrefix,
      footnoteLabel: t("markdown.footnotes"),
      footnoteBackLabel: (referenceIndex, rereferenceIndex) =>
        t("markdown.footnoteBack", {
          ref: `${referenceIndex + 1}${rereferenceIndex > 1 ? `-${rereferenceIndex}` : ""}`,
        }),
    }),
    [idPrefix, t],
  );
  return (
    <MarkdownBlockContext.Provider value={context}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={components}
        remarkRehypeOptions={remarkRehypeOptions}
      >
        {text}
      </ReactMarkdown>
    </MarkdownBlockContext.Provider>
  );
});

// 记下展示过的流式回复:切换线程、虚拟滚动导致重新挂载时,已经显示的内容不再重放淡入。
const shownStreamingIds = new Set<string>();

interface MarkdownProps {
  readonly text: string;
  readonly streaming?: boolean;
  /** 流式回复的标识(跨重新挂载保持不变)。 */
  readonly streamingId?: string;
}

export const Markdown = memo(function Markdown({
  text,
  streaming = false,
  streamingId,
}: MarkdownProps) {
  const [textAtMount] = useState(text);
  const [remounted] = useState(
    () => streamingId !== undefined && shownStreamingIds.has(streamingId),
  );
  useEffect(() => {
    if (streaming && streamingId !== undefined) shownStreamingIds.add(streamingId);
  }, [streaming, streamingId]);
  // 每个 Markdown 实例一个脚注 id 前缀(useId 含冒号等字符,只留 id 能用的部分);保留
  // user-content- 前缀,它是 DOM clobbering 防护的约定。
  const idPrefix = `user-content-${useId().replace(/[^\w-]/g, "")}-`;
  const blocks = useMemo(
    () => (streaming ? (splitMarkdownBlocks(text) ?? [text]) : [text]),
    [streaming, text],
  );
  return (
    <div
      className="markdown"
      data-streaming={streaming && (!remounted || text !== textAtMount) ? "" : undefined}
    >
      {blocks.map((source, index) => (
        <MarkdownBlock
          // 流式时只有最后一块会变,下标就是稳定的 key
          // eslint-disable-next-line react/no-array-index-key
          key={index}
          text={source}
          live={streaming && index === blocks.length - 1}
          idPrefix={idPrefix}
        />
      ))}
    </div>
  );
});
