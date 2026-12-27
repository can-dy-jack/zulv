import type { PromptWordsResult } from "@zulv/contracts";
import { X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { useConnectionStatus } from "../state/hooks.ts";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog, DialogClose } from "../ui/Dialog.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import styles from "./PromptCloudDialog.module.css";
import { layoutWordCloud, type CloudWord } from "./wordCloudLayout.ts";

const RANGES = ["all", "30", "7"] as const;
type Range = (typeof RANGES)[number];
/** 右侧排行列几个词。 */
const TOP = 20;
/** 主题的分类色有十个,词云只轮换前面这些区分度高的。 */
const COLORS = 6;

/** 提示词词云(隐藏功能:侧栏"用量统计"按钮的右键菜单)。 */
export function PromptCloudDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("promptCloud.title")} variant="panel">
      <PromptCloud />
    </Dialog>
  );
}

/** 对话框开着才挂载:每次打开都重新统计。 */
function PromptCloud() {
  const { t } = useTranslation();
  const connected = useConnectionStatus() === "open";
  const [range, setRange] = useState<Range>("all");
  const [data, setData] = useState<PromptWordsResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!connected) return;
    let current = true;
    setData(null);
    setError(null);
    connection.request("getPromptWords", range === "all" ? {} : { days: Number(range) }).then(
      (result) => current && setData(result),
      (reason: unknown) => current && setError(errorText(reason)),
    );
    return () => {
      current = false;
    };
  }, [range, connected]);
  const words = data?.words ?? [];
  const most = words[0]?.count ?? 1;
  return (
    <div className={styles.root}>
      <header className={styles.header}>
        <h2 className={styles.title}>{t("promptCloud.title")}</h2>
        <SegmentedControl
          value={range}
          onChange={setRange}
          label={t("promptCloud.range.label")}
          options={RANGES.map((value) => ({ value, label: t(`promptCloud.range.${value}`) }))}
        />
        <DialogClose>
          <Button variant="ghost" icon aria-label={t("common.close")} className={styles.close}>
            <X size={16} strokeWidth={1.75} aria-hidden />
          </Button>
        </DialogClose>
      </header>
      {words.length === 0 ? (
        <p className={styles.status} role="status">
          {error ?? (data === null ? t("promptCloud.loading") : t("promptCloud.empty"))}
        </p>
      ) : (
        <>
          <div className={styles.body}>
            <Cloud words={words} />
            <ol className={styles.ranking} aria-label={t("promptCloud.ranking")}>
              {words.slice(0, TOP).map(({ word, count }) => (
                <li key={word} className={styles.row}>
                  <span className={styles.word}>{word}</span>
                  <span className={styles.count}>{count}</span>
                  <span className={styles.bar} style={{ width: `${(count / most) * 100}%` }} />
                </li>
              ))}
            </ol>
          </div>
          <footer className={styles.footer}>
            {t("promptCloud.summary", { prompts: data?.prompts, words: data?.distinct })}
          </footer>
        </>
      )}
    </div>
  );
}

let canvas: CanvasRenderingContext2D | null = null;

function measureText(text: string, size: number): number {
  canvas ??= document.createElement("canvas").getContext("2d");
  if (canvas === null) return text.length * size;
  canvas.font = `600 ${size}px ${getComputedStyle(document.body).fontFamily}`;
  return canvas.measureText(text).width;
}

function Cloud({ words }: { readonly words: ReadonlyArray<CloudWord> }) {
  const { t } = useTranslation();
  const [box, setBox] = useState({ width: 0, height: 0 });
  const observe = useCallback((node: HTMLDivElement | null) => {
    if (node === null) return;
    const observer = new ResizeObserver(() =>
      setBox({ width: node.clientWidth, height: node.clientHeight }),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const placed = useMemo(
    () => layoutWordCloud(words, box.width, box.height, measureText),
    [words, box.width, box.height],
  );
  return (
    <div ref={observe} className={styles.cloud}>
      <svg
        className={styles.svg}
        width={box.width}
        height={box.height}
        role="img"
        aria-label={t("promptCloud.title")}
      >
        {placed.map(({ word, count, x, y, size }, index) => (
          <Tooltip
            key={word}
            side="top"
            trigger={
              <text
                className={styles.cloudWord}
                x={x}
                y={y}
                fontSize={size}
                fill={`var(--chart-${(index % COLORS) + 1})`}
                textAnchor="middle"
                dominantBaseline="central"
              >
                {word}
              </text>
            }
          >
            {t("promptCloud.uses", { word, count })}
          </Tooltip>
        ))}
      </svg>
    </div>
  );
}
