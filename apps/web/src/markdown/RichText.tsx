import { lazy, Suspense } from "react";
import styles from "./RichText.module.css";

// Markdown + 代码高亮体积较大,按需加载:main.tsx 启动后立刻预取(`preloadMarkdown`),
// 绝大多数情况下打开第一个对话时已经就绪;没赶上时,历史消息先显示骨架,流式文本先按纯文本显示。
const loadMarkdown = () => import("./Markdown.tsx");
const Markdown = lazy(() => loadMarkdown().then((module) => ({ default: module.Markdown })));

export const preloadMarkdown = (): void => {
  loadMarkdown().catch(() => {});
};

const SKELETON_CHARS_PER_LINE = 70;
const SKELETON_MAX_LINES = 6;

/** 加载中的占位:行数按文本长度估一个大概,Markdown 渲染出来时版面不会跳太多。 */
function Skeleton({ text }: { readonly text: string }) {
  const lines = Math.min(
    SKELETON_MAX_LINES,
    Math.max(1, Math.ceil(text.length / SKELETON_CHARS_PER_LINE)),
  );
  return (
    <div className={styles.skeleton} role="status" aria-busy="true">
      {Array.from({ length: lines }, (_, index) => (
        <i key={index} className={styles.line} />
      ))}
    </div>
  );
}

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
    <Suspense
      fallback={streaming ? <span className="plain">{text}</span> : <Skeleton text={text} />}
    >
      <Markdown
        text={text}
        streaming={streaming}
        {...(streamingId === undefined ? {} : { streamingId })}
      />
    </Suspense>
  );
}
