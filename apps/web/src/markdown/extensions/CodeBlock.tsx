import { ChevronDown, ChevronUp, Download, WrapText } from "lucide-react";
import { lazy, Suspense, useContext, useState, type ReactNode } from "react";
import {
  codeDownloadName,
  codeFenceLines,
  codeFenceTitle,
  mergeLineRanges,
  type LineRange,
} from "./codeMeta.ts";
import { useMarkdownPrefs } from "../markdownPrefs.ts";
import styles from "./CodeBlock.module.css";
import { useTranslation } from "../../i18n/index.ts";
import { LanguageIcon } from "../../icons/LanguageIcon.tsx";
import { isClosedCodeFence } from "../markdownBlocks.ts";
import { MarkdownBlockContext } from "../markdownContext.ts";
import { Button } from "../../ui/Button.tsx";
import { CopyIcon } from "../../ui/CopyIcon.tsx";
import { useCopied } from "../../ui/useCopied.ts";

interface HastNode {
  readonly type?: string;
  readonly value?: string;
  readonly position?:
    | {
        readonly start: { readonly offset?: number | undefined };
        readonly end: { readonly offset?: number | undefined };
      }
    | undefined;
  readonly properties?: { readonly className?: unknown } | undefined;
  readonly children?: ReadonlyArray<HastNode> | undefined;
}

// 图表渲染(mermaid 本体 + 主题)按需加载;加载完成前先显示普通代码块。
const MermaidBlock = lazy(() =>
  import("./MermaidBlock.tsx").then((module) => ({ default: module.MermaidBlock })),
);

// 超过这么多行的代码块默认折叠;值要和 CodeBlock.module.css 里折叠高度保持一致。
const COLLAPSED_MAX_LINES = 20;

// 行底色:info 串高亮行用强调色淡底,diff 的 +/- 行用新增/删除底色。
const LINE_BG: Record<LineRange["kind"], string> = {
  highlight: "var(--accent-subtle)",
  added: "var(--line-added)",
  removed: "var(--line-removed)",
};

const textOf = (node: HastNode): string =>
  node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(textOf).join("");

function languageOf(node: HastNode | undefined): string | null {
  const className = node?.children?.[0]?.properties?.className;
  if (!Array.isArray(className)) return null;
  const match = className.find(
    (name): name is string => typeof name === "string" && name.startsWith("language-"),
  );
  return match === undefined ? null : match.slice("language-".length);
}

export function CodeBlock({
  node,
  children,
}: {
  readonly node?: HastNode | undefined;
  readonly children?: ReactNode;
}) {
  const { t } = useTranslation();
  const [copied, copy] = useCopied();
  const [wrap, setWrap] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // 行号开关是全局偏好(设置 → 外观),默认开启
  const lineNumbers = useMarkdownPrefs().lineNumbers;
  const block = useContext(MarkdownBlockContext);
  const language = languageOf(node);
  const rawCode = node === undefined ? "" : textOf(node);
  const code = rawCode.replace(/\n$/, "");
  const lineCount = code === "" ? 1 : code.split("\n").length;
  const collapsible = lineCount > COLLAPSED_MAX_LINES;
  // 流式输出中最后一块里的围栏可能还没写完:没闭合时代码还在增长,先不让复制/下载
  const start = node?.position?.start.offset;
  const end = node?.position?.end.offset;
  const fenceSource =
    start !== undefined && end !== undefined ? block.text.slice(start, end) : null;
  const writing = block.live && !(fenceSource !== null && isClosedCodeFence(fenceSource, rawCode));
  // 流式中围栏还没写完时不折叠,避免高度跳动
  const collapsed = collapsible && !expanded && !writing;
  // 带底色的行:info 串里的 {1,3-5} 高亮,以及 diff 语言的 +/- 行(跳过 +++/--- 文件头)
  const lineRanges: LineRange[] = [];
  if (fenceSource !== null) {
    for (const [from, to] of codeFenceLines(fenceSource)) {
      const lo = Math.max(1, from);
      const hi = Math.min(lineCount, to);
      if (hi >= lo) lineRanges.push({ from: lo, to: hi, kind: "highlight" });
    }
  }
  if (language === "diff") {
    code.split("\n").forEach((line, index) => {
      if (line.startsWith("+++") || line.startsWith("---")) return;
      if (line.startsWith("+")) lineRanges.push({ from: index + 1, to: index + 1, kind: "added" });
      else if (line.startsWith("-"))
        lineRanges.push({ from: index + 1, to: index + 1, kind: "removed" });
    });
  }
  const mergedLines = mergeLineRanges(lineRanges);
  // 行高固定 1.5em、pre 的 padding-top 是 10px(和 CodeBlock.module.css 保持一致),背景按行定位;
  // wrap 时折行会错位,不画行底色
  const lineBgStyle =
    mergedLines.length > 0 && !wrap
      ? {
          backgroundImage: mergedLines
            .map((range) => `linear-gradient(${LINE_BG[range.kind]} 0 0)`)
            .join(","),
          backgroundSize: mergedLines.map(() => "100% 1.5em").join(","),
          backgroundPosition: mergedLines
            .map((range) => `0 calc(10px + ${(range.from - 1) * 1.5}em)`)
            .join(","),
          backgroundRepeat: "no-repeat",
        }
      : undefined;
  // info 串里的文件名(```ts title="src/main.ts" / ```ts [src/main.ts])
  const title = fenceSource === null ? null : codeFenceTitle(fenceSource);
  const download = () => {
    const url = URL.createObjectURL(new Blob([code], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = codeDownloadName(title, language);
    link.click();
    URL.revokeObjectURL(url);
  };
  // 折叠时只渲染看得见的行号,长文件不会把 DOM 撑爆
  const gutterLines = collapsed ? Math.min(lineCount, COLLAPSED_MAX_LINES) : lineCount;
  const renderPlain = (leading?: ReactNode, notice?: ReactNode) => (
    <div
      className={styles.block}
      data-writing={writing || undefined}
      data-collapsed={collapsed || undefined}
      data-wrap={wrap || undefined}
      data-lines={lineNumbers ? "true" : "false"}
    >
      <div className={styles.head}>
        <span className={styles.lights} aria-hidden>
          <i />
          <i />
          <i />
        </span>
        <span className={styles.lang}>
          <LanguageIcon language={language} />
          <span className={styles.langName}>{language ?? t("markdown.plainText")}</span>
        </span>
        {title !== null && (
          <span className={styles.file} data-file={title} title={title}>
            {title}
          </span>
        )}
        <span className={styles.actions}>
          {leading}
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-pressed={wrap}
            aria-label={t("markdown.wrap")}
            title={t("markdown.wrap")}
            onClick={() => setWrap((value) => !value)}
          >
            <WrapText size={13} strokeWidth={1.75} aria-hidden />
          </Button>
          {collapsible && (
            <Button
              variant="ghost"
              size="xs"
              icon
              aria-expanded={expanded}
              aria-label={expanded ? t("markdown.collapse") : t("markdown.expand")}
              title={expanded ? t("markdown.collapse") : t("markdown.expand")}
              disabled={writing}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? (
                <ChevronUp size={13} strokeWidth={1.75} aria-hidden />
              ) : (
                <ChevronDown size={13} strokeWidth={1.75} aria-hidden />
              )}
            </Button>
          )}
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("markdown.download")}
            title={t("markdown.download")}
            disabled={writing}
            onClick={download}
          >
            <Download size={13} strokeWidth={1.75} aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("common.copy")}
            disabled={writing}
            title={copied ? t("common.copied") : t("common.copy")}
            onClick={() => copy(code)}
          >
            <CopyIcon copied={copied} size={13} />
          </Button>
        </span>
      </div>
      {notice}
      <div className={styles.body}>
        <div className={styles.gutter} data-gutter aria-hidden>
          {Array.from({ length: gutterLines }, (_, i) => (
            <span key={i}>{i + 1}</span>
          ))}
        </div>
        <pre className={styles.pre} style={lineBgStyle}>
          {children}
        </pre>
      </div>
    </div>
  );
  // mermaid 围栏:写完后画成图,画不出来或切到"源码"时退回上面这个普通代码块
  if (language === "mermaid")
    return (
      <Suspense fallback={renderPlain()}>
        <MermaidBlock code={code} writing={writing} renderSource={renderPlain} />
      </Suspense>
    );
  return renderPlain();
}
