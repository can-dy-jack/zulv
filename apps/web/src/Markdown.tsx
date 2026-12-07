import { memo, useEffect, useMemo, useState } from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { CodeBlock } from "./CodeBlock.tsx";
import { splitMarkdownBlocks } from "./markdownBlocks.ts";
import { MarkdownBlockContext } from "./markdownContext.ts";

const remarkPlugins = [remarkGfm];
// 只高亮标了语言的围栏代码块;不自动猜测语言,未知语言原样显示。
const rehypePlugins: NonNullable<Options["rehypePlugins"]> = [
  [rehypeHighlight, { detect: false, ignoreMissing: true }],
];

// 原始 HTML 不会被渲染(react-markdown 默认转义)。外部链接新标签打开;纯锚点(#fn-1 脚注跳转)
// 不加 target,走浏览器默认的页内滚动。
const components: Components = {
  pre: CodeBlock,
  a: ({ node: _node, href, ...props }) =>
    typeof href === "string" && href.startsWith("#") ? (
      <a href={href} {...props} />
    ) : (
      <a href={href} {...props} target="_blank" rel="noopener noreferrer" />
    ),
  img: ({ src, alt }) => <MarkdownImage src={src} alt={alt} />,
};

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
}: {
  readonly text: string;
  readonly live: boolean;
}) {
  const context = useMemo(() => ({ text, live }), [text, live]);
  return (
    <MarkdownBlockContext.Provider value={context}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={components}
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
        />
      ))}
    </div>
  );
});
