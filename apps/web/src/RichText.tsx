import { lazy, Suspense } from "react";

// Markdown + 代码高亮体积较大,按需加载;加载完成前先按纯文本显示。
const Markdown = lazy(() =>
  import("./Markdown.tsx").then((module) => ({ default: module.Markdown })),
);

export function RichText({
  text,
  streaming = false,
  streamingId,
}: {
  readonly text: string;
  readonly streaming?: boolean;
  readonly streamingId?: string;
}) {
  return (
    <Suspense fallback={<span className="plain">{text}</span>}>
      <Markdown
        text={text}
        streaming={streaming}
        {...(streamingId === undefined ? {} : { streamingId })}
      />
    </Suspense>
  );
}
