import { ChevronDown, ChevronUp, Download, WrapText } from "lucide-react";
import { useContext, useState, type ReactNode } from "react";
import { codeDownloadName, codeFenceTitle } from "./codeMeta.ts";
import styles from "./CodeBlock.module.css";
import { useTranslation } from "./i18n/index.ts";
import { LanguageIcon } from "./LanguageIcon.tsx";
import { isClosedCodeFence } from "./markdownBlocks.ts";
import { MarkdownBlockContext } from "./markdownContext.ts";
import { Button } from "./ui/Button.tsx";
import { CopyIcon } from "./ui/CopyIcon.tsx";
import { useCopied } from "./useCopied.ts";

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

// 超过这么多行的代码块默认折叠;值要和 CodeBlock.module.css 里折叠高度保持一致。
const COLLAPSED_MAX_LINES = 20;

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
  return (
    <div
      className={styles.block}
      data-writing={writing || undefined}
      data-collapsed={collapsed || undefined}
      data-wrap={wrap || undefined}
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
      <div className={styles.body}>
        <div className={styles.gutter} data-gutter aria-hidden>
          {Array.from({ length: gutterLines }, (_, i) => (
            <span key={i}>{i + 1}</span>
          ))}
        </div>
        <pre className={styles.pre}>{children}</pre>
      </div>
    </div>
  );
}
