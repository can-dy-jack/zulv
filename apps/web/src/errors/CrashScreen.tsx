import { AlertTriangle, Copy, Home, RefreshCw, RotateCcw } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { CopyIcon } from "../ui/CopyIcon.tsx";
import { useCopied } from "../ui/useCopied.ts";
import { describeError, formatCrashReport, isChunkLoadError } from "./crash.ts";
import styles from "./CrashScreen.module.css";

interface CrashProps {
  readonly error: unknown;
  readonly componentStack: string | null;
  /** 重新渲染出错的那一块(没有就不显示"重试")。 */
  readonly onRetry?: (() => void) | undefined;
  /** 回首页;不给就用整页跳转(路由可能已经坏了)。 */
  readonly onHome?: (() => void) | undefined;
}

function useReport({ error, componentStack }: CrashProps) {
  const [copied, copy] = useCopied();
  return {
    copied,
    copy: () =>
      copy(
        formatCrashReport({
          error,
          componentStack,
          url: window.location.href,
          userAgent: navigator.userAgent,
        }),
      ),
  };
}

const reload = () => window.location.reload();
const goHome = () => window.location.assign("/");

function Details({ error }: { readonly error: unknown }) {
  const { t } = useTranslation();
  const { name, message, stack } = describeError(error);
  return (
    <details className={styles.details}>
      <summary>{t("crash.details")}</summary>
      <pre className="selectable">{`${name}: ${message}${stack === "" ? "" : `\n\n${stack}`}`}</pre>
    </details>
  );
}

/**
 * 整页崩溃(最外层边界或路由出错):居中的卡片,能重新加载、回首页、复制错误详情。
 * 懒加载的代码块取不到时(服务更新后旧页面还开着)换成"应用刚更新过"的说明,只给重新加载。
 */
export function CrashPage(props: CrashProps) {
  const { t } = useTranslation();
  const { copied, copy } = useReport(props);
  const stale = isChunkLoadError(props.error);
  return (
    <div className={styles.page} role="alert" data-crash="page">
      <div className={styles.card}>
        <AlertTriangle size={28} strokeWidth={1.5} className={styles.icon} aria-hidden />
        <h1 className={styles.title}>{stale ? t("crash.staleTitle") : t("crash.pageTitle")}</h1>
        <p className={styles.hint}>{stale ? t("crash.staleHint") : t("crash.pageHint")}</p>
        <div className={styles.actions}>
          <Button variant="primary" onClick={reload}>
            <RefreshCw size={14} strokeWidth={1.75} aria-hidden />
            {t("crash.reload")}
          </Button>
          {!stale && props.onRetry !== undefined && (
            <Button onClick={props.onRetry}>
              <RotateCcw size={14} strokeWidth={1.75} aria-hidden />
              {t("crash.retry")}
            </Button>
          )}
          {!stale && (
            <Button onClick={props.onHome ?? goHome}>
              <Home size={14} strokeWidth={1.75} aria-hidden />
              {t("crash.home")}
            </Button>
          )}
          <Button variant="ghost" onClick={copy}>
            <CopyIcon copied={copied} size={14} />
            {copied ? t("common.copied") : t("crash.copy")}
          </Button>
        </div>
        <Details error={props.error} />
      </div>
    </div>
  );
}

/**
 * 局部崩溃(右侧面板的某个标签页、对话时间线、对话框):只占出错的那一块,页面其余部分照常能用。
 * 有"重试"和"复制错误详情";懒加载失败时提示重新加载。
 */
export function PanelCrash(props: CrashProps) {
  const { t } = useTranslation();
  const { copied, copy } = useReport(props);
  const stale = isChunkLoadError(props.error);
  return (
    <div className={styles.panel} role="alert" data-crash="panel">
      <AlertTriangle size={20} strokeWidth={1.5} className={styles.icon} aria-hidden />
      <div className={styles.panelTitle}>
        {stale ? t("crash.staleTitle") : t("crash.panelTitle")}
      </div>
      <p className={styles.hint}>{stale ? t("crash.staleHint") : t("crash.panelHint")}</p>
      <div className={styles.actions}>
        {stale ? (
          <Button variant="primary" size="sm" onClick={reload}>
            <RefreshCw size={13} strokeWidth={1.75} aria-hidden />
            {t("crash.reload")}
          </Button>
        ) : (
          props.onRetry !== undefined && (
            <Button variant="primary" size="sm" onClick={props.onRetry}>
              <RotateCcw size={13} strokeWidth={1.75} aria-hidden />
              {t("crash.retry")}
            </Button>
          )
        )}
        <Button variant="ghost" size="sm" onClick={copy}>
          <Copy size={13} strokeWidth={1.75} aria-hidden />
          {copied ? t("common.copied") : t("crash.copy")}
        </Button>
      </div>
      <Details error={props.error} />
    </div>
  );
}
