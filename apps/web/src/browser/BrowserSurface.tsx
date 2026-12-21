import type { ThreadPort } from "@zulv/contracts";
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  CirclePause,
  CirclePlay,
  Crosshair,
  ExternalLink,
  Globe,
  RotateCw,
  Server,
  SquareCode,
  SquareDashedMousePointer,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { displayAddress, normalizeAddress } from "./address.ts";
import type { BrowserOwner } from "../panels/rightPanelState.ts";
import { browserStore, useBrowserView } from "./browserStore.ts";
import { loadRecent, type RecentPage } from "./recent.ts";
import { portLabel } from "./threadPorts.ts";
import { browserMode } from "./driver.ts";
import { REMOTE_ONLY } from "./iframeDriver.ts";
import { usePicker } from "./usePicker.tsx";
import { browserShortcut } from "./browserKeys.ts";
import { ViewportBar, ViewportMenu } from "./ViewportControls.tsx";
import { isMacPlatform } from "../commands/shortcuts.ts";
import styles from "./BrowserSurface.module.css";

interface BrowserSurfaceProps {
  readonly threadId: string;
  readonly surfaceId: string;
  /** 标签页记的地址;空是新标签页。 */
  readonly url: string;
  readonly owner: BrowserOwner;
  /** 新标签页里打开了一个地址(实例由此建出来)。 */
  readonly onNavigate: (url: string) => void;
  /** 线程里检测到的本机服务(新标签页里列出来);还不知道是 null。 */
  readonly ports: ReadonlyArray<ThreadPort> | null;
}

/** 交给系统浏览器:窗口的 setWindowOpenHandler 只放行 http(s)。 */
const openExternally = (url: string) => void window.open(url, "_blank", "noopener,noreferrer");

/**
 * 右侧面板的浏览器标签页:工具栏(后退、前进、刷新/停止、地址栏、在系统浏览器打开、开发者工具)、加载进度条、
 * 内容占位。网页本身不在这里:由 browserStore 把 webview 盖到占位元素上(切走时移到屏幕外,页面不重新加载)。
 * 地址为空时是新标签页:地址框 + 最近访问。
 */
export function BrowserSurface({
  threadId,
  surfaceId,
  url,
  owner,
  onNavigate,
  ports,
}: BrowserSurfaceProps) {
  if (url === "") return <NewTab onNavigate={onNavigate} ports={ports} />;
  return <BrowserPage threadId={threadId} surfaceId={surfaceId} url={url} owner={owner} />;
}

function BrowserPage({
  threadId,
  surfaceId,
  url,
  owner,
}: Omit<BrowserSurfaceProps, "onNavigate" | "ports">) {
  const { t } = useTranslation();
  const placeholder = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const view = useBrowserView(threadId, surfaceId);
  /** 正在改的地址;null 是没在改,显示当前页面的地址。 */
  const [draft, setDraft] = useState<string | null>(null);
  const initial = useRef({ url, owner });

  useEffect(() => {
    const element = placeholder.current;
    if (element === null) return;
    browserStore.show(threadId, surfaceId, initial.current.url, element, initial.current.owner);
    return () => browserStore.hide(threadId, surfaceId, element);
  }, [threadId, surfaceId]);

  // 焦点在网页里按 ⌘L
  const focusRequest = view?.addressFocusRequest ?? 0;
  useEffect(() => {
    if (focusRequest === 0) return;
    address.current?.focus();
    address.current?.select();
  }, [focusRequest]);

  const driver = () => browserStore.driver(threadId, surfaceId);
  const current = view?.url ?? url;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const target = normalizeAddress(draft ?? "");
    setDraft(null);
    if (target === null) return;
    driver()?.navigate(target);
    driver()?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    setDraft(null);
    driver()?.focus();
  };
  const loading = view?.loading ?? true;
  const error = view?.error ?? null;
  const picker = usePicker({ threadId, surfaceId, placeholder, url: current });
  const webview = browserMode() === "webview";

  // 焦点在标签页里(地址栏、工具栏按钮)时的浏览器快捷键,优先于同键位的全局命令
  const onShortcut = (event: KeyboardEvent<HTMLDivElement>) => {
    const command = browserShortcut(event, isMacPlatform());
    if (command === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (command === "focus-address") {
      address.current?.focus();
      address.current?.select();
    } else if (command === "reload") driver()?.reload();
    else if (command === "back") driver()?.back();
    else driver()?.forward();
  };

  return (
    <div className={styles.root} data-browser-surface={surfaceId} onKeyDown={onShortcut}>
      <form className={styles.toolbar} onSubmit={submit}>
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label={t("browser.back")}
          title={t("browser.back")}
          disabled={view?.canGoBack !== true}
          onClick={() => driver()?.back()}
        >
          <ArrowLeft size={14} strokeWidth={1.75} aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label={t("browser.forward")}
          title={t("browser.forward")}
          disabled={view?.canGoForward !== true}
          onClick={() => driver()?.forward()}
        >
          <ArrowRight size={14} strokeWidth={1.75} aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label={loading ? t("browser.stop") : t("browser.reload")}
          title={loading ? t("browser.stop") : t("browser.reload")}
          onClick={() => (loading ? driver()?.stop() : driver()?.reload())}
        >
          {loading ? (
            <X size={14} strokeWidth={1.75} aria-hidden />
          ) : (
            <RotateCw size={14} strokeWidth={1.75} aria-hidden />
          )}
        </Button>
        <input
          ref={address}
          className={styles.address}
          value={draft ?? displayAddress(current)}
          spellCheck={false}
          autoComplete="off"
          aria-label={t("browser.address")}
          placeholder={t("browser.addressPlaceholder")}
          data-browser-address
          onChange={(event) => setDraft(event.target.value)}
          onFocus={(event) => {
            setDraft(event.target.value);
            event.target.select();
          }}
          onBlur={() => setDraft(null)}
          onKeyDown={onKeyDown}
        />
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label={t("browser.pick.element")}
          title={t("browser.pick.element")}
          aria-pressed={picker.mode === "element"}
          data-active={picker.mode === "element" || undefined}
          className={styles.toggle}
          data-browser-pick="element"
          disabled={view === undefined || error !== null}
          onClick={() => picker.toggle("element")}
        >
          <Crosshair size={14} strokeWidth={1.75} aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label={t("browser.pick.region")}
          title={t("browser.pick.region")}
          aria-pressed={picker.mode === "region"}
          data-active={picker.mode === "region" || undefined}
          className={styles.toggle}
          data-browser-pick="region"
          disabled={view === undefined || error !== null}
          onClick={() => picker.toggle("region")}
        >
          <SquareDashedMousePointer size={14} strokeWidth={1.75} aria-hidden />
        </Button>
        <ViewportMenu
          threadId={threadId}
          surfaceId={surfaceId}
          viewport={view?.viewport ?? null}
          disabled={view === undefined}
        />
        {view?.owner === "agent" && (
          <>
            <span
              className={styles.agent}
              data-active={(view.agentActive && !view.agentPaused) || undefined}
              data-browser-agent-state
            >
              <Bot size={12} strokeWidth={2} aria-hidden />
              {view.agentPaused
                ? t("browser.agent.paused")
                : view.agentActive
                  ? t("browser.agent.active")
                  : t("browser.agent.owned")}
            </span>
            <Button
              variant="ghost"
              size="xs"
              icon
              aria-label={view.agentPaused ? t("browser.agent.resume") : t("browser.agent.pause")}
              title={view.agentPaused ? t("browser.agent.resume") : t("browser.agent.pause")}
              data-browser-agent-toggle
              onClick={() => browserStore.setAgentPaused(threadId, surfaceId, !view.agentPaused)}
            >
              {view.agentPaused ? (
                <CirclePlay size={14} strokeWidth={1.75} aria-hidden />
              ) : (
                <CirclePause size={14} strokeWidth={1.75} aria-hidden />
              )}
            </Button>
          </>
        )}
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label={t("browser.openExternal")}
          title={t("browser.openExternal")}
          onClick={() => openExternally(current)}
        >
          <ExternalLink size={14} strokeWidth={1.75} aria-hidden />
        </Button>
        {/* 网页版(iframe)没有开发者工具可开 */}
        {webview && (
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("browser.devTools")}
            title={t("browser.devTools")}
            onClick={() => driver()?.openDevTools()}
          >
            <SquareCode size={14} strokeWidth={1.75} aria-hidden />
          </Button>
        )}
      </form>
      <div className={styles.progress} data-active={loading || undefined} aria-hidden />
      {view?.viewport != null && (
        <ViewportBar
          threadId={threadId}
          surfaceId={surfaceId}
          viewport={view.viewport}
          scale={view.viewportScale}
        />
      )}
      <div
        ref={placeholder}
        className={styles.content}
        data-emulating={(view?.viewport != null && error === null) || undefined}
      >
        {error !== null && (
          <div className={styles.error} role="alert">
            <Globe size={28} strokeWidth={1.5} aria-hidden />
            <h2 className={styles.errorTitle}>
              {error.code === REMOTE_ONLY ? t("browser.remoteOnly") : t("browser.loadFailed")}
            </h2>
            <p className={styles.errorDetail}>
              {displayAddress(error.url)}
              {error.code !== REMOTE_ONLY && (
                <>
                  <br />
                  <code>{error.description}</code>
                </>
              )}
            </p>
            {error.code === REMOTE_ONLY ? (
              <Button size="sm" onClick={() => openExternally(error.url)}>
                {t("browser.openExternal")}
              </Button>
            ) : (
              <Button size="sm" onClick={() => driver()?.navigate(error.url)}>
                {t("browser.retry")}
              </Button>
            )}
          </div>
        )}
      </div>
      {picker.card}
    </div>
  );
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

function NewTab({ onNavigate, ports }: Pick<BrowserSurfaceProps, "onNavigate" | "ports">) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [recent] = useState<RecentPage[]>(loadRecent);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const target = normalizeAddress(text);
    if (target !== null) onNavigate(target);
  };
  return (
    <div className={styles.newTab} data-browser-new-tab>
      <form className={styles.newTabForm} onSubmit={submit}>
        <Globe size={16} strokeWidth={1.75} aria-hidden className={styles.newTabIcon} />
        <input
          className={styles.newTabInput}
          value={text}
          // 新开的标签页直接能打字
          autoFocus
          spellCheck={false}
          autoComplete="off"
          aria-label={t("browser.address")}
          placeholder={t("browser.addressPlaceholder")}
          data-browser-address
          onChange={(event) => setText(event.target.value)}
        />
      </form>
      <section className={styles.section} data-browser-ports>
        <h3 className={styles.sectionTitle}>{t("browser.detected")}</h3>
        {ports !== null && ports.length === 0 && (
          <p className={styles.hint}>{t("browser.detectedEmpty")}</p>
        )}
        {ports !== null && ports.length > 0 && (
          <ul className={styles.list}>
            {ports.map((port) => (
              <li key={port.port}>
                <button
                  type="button"
                  className={styles.row}
                  title={port.url}
                  onClick={() => onNavigate(port.url)}
                >
                  <span className={styles.rowTitle}>
                    <Server size={12} strokeWidth={1.75} aria-hidden className={styles.rowIcon} />
                    {portLabel(port)}
                  </span>
                  {port.process !== null && (
                    <span className={styles.rowUrl}>
                      {port.pid === null
                        ? port.process
                        : t("browser.process", { name: port.process, pid: port.pid })}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {recent.length > 0 && (
        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>{t("browser.recent")}</h3>
          <ul className={styles.list}>
            {recent.map((page) => (
              <li key={page.url}>
                <button
                  type="button"
                  className={styles.row}
                  title={page.url}
                  onClick={() => onNavigate(page.url)}
                >
                  <span className={styles.rowTitle}>{page.title || hostOf(page.url)}</span>
                  <span className={styles.rowUrl}>{displayAddress(page.url)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
