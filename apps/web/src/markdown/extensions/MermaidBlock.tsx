import { Code, FileDown, ImageDown, Workflow } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "../../i18n/index.ts";
import codeStyles from "./CodeBlock.module.css";
import { mermaidConfig } from "./mermaidTheme.ts";
import styles from "./MermaidBlock.module.css";
import { useFonts, useTheme } from "../../theme/index.ts";
import { Button } from "../../ui/Button.tsx";
import { CopyIcon } from "../../ui/CopyIcon.tsx";
import { useCopied } from "../../ui/useCopied.ts";

type MermaidApi = typeof import("mermaid").default;
type MermaidConfigValue = ReturnType<typeof mermaidConfig>;

type Outcome = { readonly svg: string } | { readonly error: string };

// mermaid 很大,单独成块,第一次遇到 ```mermaid 才加载;加载失败下次再试。
let loading: Promise<MermaidApi> | null = null;
const loadMermaid = () =>
  (loading ??= import("mermaid").then(
    (module) => module.default,
    (error: unknown) => {
      loading = null;
      throw error;
    },
  ));

// 渲染是全局状态(initialize 的配置、临时节点),排成一队一个个来,换主题时不会串配置。
let queue: Promise<unknown> = Promise.resolve();

function renderDiagram(id: string, code: string, config: MermaidConfigValue): Promise<Outcome> {
  const run = async (): Promise<Outcome> => {
    try {
      const mermaid = await loadMermaid();
      mermaid.initialize(config);
      // 先解析:语法错误在这里抛出,不会像 render 那样往 body 里塞一个错误 SVG
      await mermaid.parse(code);
      const { svg } = await mermaid.render(id, code);
      return { svg };
    } catch (error) {
      document.getElementById(id)?.remove();
      document.getElementById(`d${id}`)?.remove();
      const message = error instanceof Error ? error.message : String(error);
      // mermaid 的解析错误是多行的(首行"Parse error on line 2:",中间回显源码,末行才是期望什么);取首尾两行
      const lines = message
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "");
      const brief = lines.length > 1 ? `${lines[0]} ${lines[lines.length - 1]}` : (lines[0] ?? "");
      return { error: brief.slice(0, 200) };
    }
  };
  const result = queue.then(run, run);
  queue = result;
  return result;
}

// 同一份源码 + 同一套主题只画一次(虚拟滚动、切线程会反复挂载);只留最近的一些。
const CACHE_LIMIT = 40;
const cache = new Map<string, Outcome>();
function remember(key: string, outcome: Outcome) {
  cache.delete(key);
  cache.set(key, outcome);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function downloadSvg(svg: string) {
  saveBlob(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }), "diagram.svg");
}

// "100%" 不是具体尺寸,px 才算数
function parsePx(value: string | null): number | null {
  if (value === null || value.endsWith("%")) return null;
  const n = Number.parseFloat(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// 画布尺寸取 SVG 声明的原始尺寸(mermaid 根上 width 常是 "100%",以 viewBox 为准)
function svgIntrinsicSize(svg: string): { width: number; height: number } | null {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = doc.documentElement;
  if (root.nodeName !== "svg" || root.getElementsByTagName("parsererror").length > 0) return null;
  const [, , vw, vh] =
    root
      .getAttribute("viewBox")
      ?.trim()
      .split(/[\s,]+/)
      .map(Number) ?? [];
  if (
    vw !== undefined &&
    vh !== undefined &&
    Number.isFinite(vw) &&
    Number.isFinite(vh) &&
    vw > 0 &&
    vh > 0
  ) {
    return { width: vw, height: vh };
  }
  const width = parsePx(root.getAttribute("width"));
  const height = parsePx(root.getAttribute("height"));
  return width !== null && height !== null ? { width, height } : null;
}

// PNG 是光栅化的固定 2x;SVG 才是无损的,要无损下 SVG
const PNG_SCALE = 2;

// <img> 里的 SVG 加载不了网页字体(Inter Variable),文字回退到字体栈后面的系统字体;
// SVG 没有外链资源,画布不会因此被污染。
async function svgToPng(svg: string): Promise<Blob> {
  // CSP 的 img-src 不放行 blob:,图片要用 data: URL 加载
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("mermaid png: image load failed"));
    img.src = url;
  });
  const declared = svgIntrinsicSize(svg);
  const width = declared?.width || image.naturalWidth;
  const height = declared?.height || image.naturalHeight;
  if (!(width > 0) || !(height > 0)) throw new Error("mermaid png: unknown size");
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * PNG_SCALE);
  canvas.height = Math.round(height * PNG_SCALE);
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("mermaid png: no 2d context");
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (blob === null) throw new Error("mermaid png: toBlob failed");
  return blob;
}

async function downloadPng(svg: string) {
  saveBlob(await svgToPng(svg), "diagram.png");
}

/**
 * mermaid 围栏:写完(流式时围栏闭合)后画成图;写的过程中、画不出来(语法错)、或用户切到"源码"时,
 * 显示普通代码块(`renderSource`,可塞进切换按钮和错误提示)。主题变了会按新配色重画。
 */
export function MermaidBlock({
  code,
  writing,
  renderSource,
}: {
  readonly code: string;
  readonly writing: boolean;
  readonly renderSource: (leading?: ReactNode, notice?: ReactNode) => ReactNode;
}) {
  const { t } = useTranslation();
  const [copied, copy] = useCopied();
  // PNG 光栅化失败(极少见)时给 1.5 秒的失败提示,不许无声失败
  const [pngFailed, setPngFailed] = useState(false);
  const pngTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(pngTimer.current), []);
  const downloadDiagramPng = (svg: string) => {
    void downloadPng(svg).catch(() => {
      setPngFailed(true);
      clearTimeout(pngTimer.current);
      pngTimer.current = setTimeout(() => setPngFailed(false), 1500);
    });
  };
  const theme = useTheme().resolved;
  const fonts = useFonts();
  const [view, setView] = useState<"diagram" | "source">("diagram");
  const id = `mermaid-${useId().replace(/[^\w-]/g, "")}`;
  // 字体可以在设置里改,写成 --font-sans 的实际值(带后备栈)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const config = useMemo(() => {
    const family = getComputedStyle(document.documentElement)
      .getPropertyValue("--font-sans")
      .trim();
    return mermaidConfig(theme, family);
  }, [theme, fonts.sans]);
  const key = useMemo(() => `${JSON.stringify(config)}\0${code}`, [config, code]);
  const [outcome, setOutcome] = useState<Outcome | null>(() => cache.get(key) ?? null);

  useEffect(() => {
    if (writing || code.trim() === "") return;
    const cached = cache.get(key);
    if (cached !== undefined) {
      setOutcome(cached);
      return;
    }
    let cancelled = false;
    void renderDiagram(id, code, config).then((result) => {
      remember(key, result);
      if (!cancelled) setOutcome(result);
    });
    return () => {
      cancelled = true;
    };
  }, [key, writing, id, code, config]);

  const failed = outcome !== null && "error" in outcome;
  const svg = outcome !== null && "svg" in outcome ? outcome.svg : null;
  if (writing || failed || svg === null || view === "source") {
    const toggle =
      svg !== null && !writing ? (
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label={t("markdown.viewDiagram")}
          title={t("markdown.viewDiagram")}
          onClick={() => setView("diagram")}
        >
          <Workflow size={13} strokeWidth={1.75} aria-hidden />
        </Button>
      ) : undefined;
    const notice =
      failed && !writing ? (
        <div className={codeStyles.notice} role="alert">
          {t("markdown.diagramError", { message: outcome.error })}
        </div>
      ) : undefined;
    return renderSource(toggle, notice);
  }
  return (
    <div className={codeStyles.block}>
      <div className={codeStyles.head}>
        <span className={codeStyles.lights} aria-hidden>
          <i />
          <i />
          <i />
        </span>
        <span className={codeStyles.lang}>
          <span className={codeStyles.langName}>mermaid</span>
        </span>
        <span className={codeStyles.actions}>
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("markdown.viewSource")}
            title={t("markdown.viewSource")}
            onClick={() => setView("source")}
          >
            <Code size={13} strokeWidth={1.75} aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={pngFailed ? t("markdown.downloadFailed") : t("markdown.downloadPng")}
            title={pngFailed ? t("markdown.downloadFailed") : t("markdown.downloadPng")}
            onClick={() => downloadDiagramPng(svg)}
          >
            <ImageDown size={13} strokeWidth={1.75} aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("markdown.downloadSvg")}
            title={t("markdown.downloadSvg")}
            onClick={() => downloadSvg(svg)}
          >
            <FileDown size={13} strokeWidth={1.75} aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("common.copy")}
            title={copied ? t("common.copied") : t("common.copy")}
            onClick={() => copy(code)}
          >
            <CopyIcon copied={copied} size={13} />
          </Button>
        </span>
      </div>
      <div
        className={styles.stage}
        data-mermaid-stage
        // 已由 mermaid 在 securityLevel: strict 下转义并经 DOMPurify 清理
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </div>
  );
}
