import { Check, Copy, WrapText } from "lucide-react";
import { useContext, useState, type ReactNode } from "react";
import styles from "./CodeBlock.module.css";
import { useTranslation } from "./i18n/index.ts";
import { isClosedCodeFence } from "./markdownBlocks.ts";
import { MarkdownBlockContext } from "./markdownContext.ts";
import { Button } from "./ui/Button.tsx";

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
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(false);
  const block = useContext(MarkdownBlockContext);
  const language = languageOf(node);
  const rawCode = node === undefined ? "" : textOf(node);
  const code = rawCode.replace(/\n$/, "");
  // 流式输出中最后一块里的围栏可能还没写完:没闭合时代码还在增长,先不让复制
  const start = node?.position?.start.offset;
  const end = node?.position?.end.offset;
  const writing =
    block.live &&
    !(
      start !== undefined &&
      end !== undefined &&
      isClosedCodeFence(block.text.slice(start, end), rawCode)
    );
  return (
    <div className={styles.block} data-writing={writing || undefined}>
      <div className={styles.head}>
        <span className={styles.lights} aria-hidden>
          <i />
          <i />
          <i />
        </span>
        <span className={styles.lang}>{language ?? t("markdown.plainText")}</span>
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
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("common.copy")}
            disabled={writing}
            title={copied ? t("common.copied") : t("common.copy")}
            onClick={() => {
              void navigator.clipboard?.writeText(code);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? (
              <Check size={13} strokeWidth={1.75} aria-hidden />
            ) : (
              <Copy size={13} strokeWidth={1.75} aria-hidden />
            )}
          </Button>
        </span>
      </div>
      <pre className={styles.pre} data-wrap={wrap}>
        {children}
      </pre>
    </div>
  );
}
