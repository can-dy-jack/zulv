import {
  DEFAULT_RUNTIME_MODE,
  URL_CANCEL_OPTION,
  URL_OPEN_OPTION,
  type RuntimeMode,
  type RuntimeRequest,
  type RuntimeRequestOption,
} from "@zulv/contracts";
import {
  ChevronDown,
  CornerDownLeft,
  ExternalLink,
  ListChecks,
  ShieldQuestion,
} from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "../i18n/index.ts";
import { RichText } from "../markdown/RichText.tsx";
import styles from "./ApprovalCard.module.css";
import { planDefaultIndex } from "./planApproval.ts";

interface ApprovalCardProps {
  readonly request: RuntimeRequest;
  readonly onRespond: (request: RuntimeRequest, optionId: string) => Promise<void>;
  /** 没有写权限的(只读)连接只能看,不能批准或拒绝。 */
  readonly disabled?: boolean;
  /** 出现时把焦点拿过来(只给第一张卡):输入框里正在写东西时不抢。 */
  readonly autoFocus?: boolean;
  /** 线程当前的权限档:计划卡片默认选中和它对应的那一项。 */
  readonly runtimeMode?: RuntimeMode;
}

const isReject = (option: RuntimeRequestOption) => option.kind.startsWith("reject");

/** 默认选中的一项:只批准这一次的那个(照 Codex 的 "1. Yes, proceed"),没有就第一项。 */
function defaultIndex(options: ReadonlyArray<RuntimeRequestOption>): number {
  const once = options.findIndex((option) => option.kind === "allow_once");
  return once === -1 ? 0 : once;
}

/** Esc 选的那一项:只拒绝这一次的优先,其次任何拒绝。 */
function rejectIndex(options: ReadonlyArray<RuntimeRequestOption>): number {
  const once = options.findIndex((option) => option.kind === "reject_once");
  return once === -1 ? options.findIndex(isReject) : once;
}

/** 输入框没有焦点,或者有焦点但是空的:这时把焦点交给审批卡不会打断用户。 */
function focusIsFree(): boolean {
  const active = document.activeElement;
  if (active === null || active === document.body) return true;
  return active instanceof HTMLTextAreaElement && active.matches("[data-composer]")
    ? active.value.trim() === ""
    : !(
        active instanceof HTMLElement &&
        active.closest("input, textarea, select, [contenteditable]")
      );
}

/**
 * 权限审批卡(照 Codex 的审批面板):上面是要做的事,下面是带编号的选项竖排,
 * ↑↓ 移动、数字键直接选、回车确认、Esc 拒绝。选项和它们的顺序原样来自 agent;
 * 每个请求都必须能被拒绝,不做"自动批准"。agent 要退出计划模式(请求带 `plan`)时是计划卡片:
 * 上面是计划正文,默认选中和线程权限档对应的选项,Esc 是"继续规划"。
 * 卡片头可以点开合:收起时只剩一行标题和摘要,把空间还给对话。
 * agent 要用户去浏览器里打开链接(请求带 `url`,比如 MCP 服务的登录)时显示链接,选"打开"先在浏览器里打开它。
 */
export const ApprovalCard = memo(function ApprovalCard({
  request,
  onRespond,
  disabled = false,
  autoFocus = false,
  runtimeMode = DEFAULT_RUNTIME_MODE,
}: ApprovalCardProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const options = request.options;
  const plan = request.plan;
  const url = request.url;
  const optionName = (option: RuntimeRequestOption) =>
    url === undefined
      ? option.name
      : option.optionId === URL_OPEN_OPTION
        ? t("approval.openLink")
        : option.optionId === URL_CANCEL_OPTION
          ? t("approval.cancel")
          : option.name;
  const initial = () =>
    plan === undefined ? defaultIndex(options) : planDefaultIndex(options, runtimeMode);
  const [active, setActive] = useState(initial);
  const [collapsed, setCollapsed] = useState(false);
  const rows = useRef<Array<HTMLButtonElement | null>>([]);
  const inert = busy || disabled;
  const reject = rejectIndex(options);

  const rootRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (autoFocus && !disabled && focusIsFree())
      rows.current[initial()]?.focus({ preventScroll: true });
    // 回答完卡片消失:焦点还在卡片里就交回输入框,不掉到 body 上
    const root = rootRef.current;
    return () => {
      if (root?.contains(document.activeElement))
        document.querySelector<HTMLTextAreaElement>("textarea[data-composer]")?.focus();
    };
    // 只在卡片出现时拿一次焦点
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const wasCollapsed = useRef(false);
  useEffect(() => {
    // 从收起展开后把焦点交给当前选项,键盘操作接着走
    if (wasCollapsed.current && !collapsed) rows.current[active]?.focus({ preventScroll: true });
    wasCollapsed.current = collapsed;
    // 只在开合变化时
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collapsed]);

  async function respond(index: number) {
    const option = options[index];
    if (option === undefined || inert) return;
    // 在用户的这次点击 / 按键里打开,免得被当成弹窗拦掉
    if (url !== undefined && option.optionId === URL_OPEN_OPTION)
      window.open(url, "_blank", "noopener,noreferrer");
    setActive(index);
    setBusy(true);
    try {
      await onRespond(request, option.optionId);
    } finally {
      setBusy(false);
    }
  }

  const move = (index: number) => {
    const next = (index + options.length) % options.length;
    setActive(next);
    rows.current[next]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(active + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      move(event.key === "Home" ? 0 : options.length - 1);
    } else if (/^[1-9]$/.test(event.key) && Number(event.key) <= options.length) {
      event.preventDefault();
      void respond(Number(event.key) - 1);
    } else if (event.key === "Escape" && reject !== -1) {
      event.preventDefault();
      event.stopPropagation();
      void respond(reject);
    }
  };

  const title =
    plan !== undefined
      ? t("plan.approvalTitle")
      : url !== undefined
        ? t("approval.urlTitle")
        : t("approval.title");
  return (
    <div
      ref={rootRef}
      className={styles.root}
      data-density="compact"
      role="group"
      aria-label={title}
      data-busy={busy || undefined}
      data-plan-approval={plan === undefined ? undefined : ""}
    >
      <button
        type="button"
        className={styles.head}
        data-plan={plan === undefined ? undefined : ""}
        aria-expanded={!collapsed}
        title={collapsed ? t("approval.expand") : t("approval.collapse")}
        data-approval-toggle
        onClick={() => setCollapsed((value) => !value)}
      >
        {plan !== undefined ? (
          <ListChecks size={16} strokeWidth={1.75} aria-hidden />
        ) : url !== undefined ? (
          <ExternalLink size={16} strokeWidth={1.75} aria-hidden />
        ) : (
          <ShieldQuestion size={16} strokeWidth={1.75} aria-hidden />
        )}
        <span className={styles.title}>{title}</span>
        {collapsed && plan === undefined && <span className={styles.summary}>{request.title}</span>}
        <ChevronDown size={14} strokeWidth={1.75} className={styles.chevron} aria-hidden />
      </button>
      {!collapsed && (
        <>
          {plan === undefined ? (
            <div className={`${styles.subject} selectable`}>
              {request.title}
              {url !== undefined && url !== request.title && (
                <a
                  className={styles.link}
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-approval-url
                >
                  {url}
                </a>
              )}
            </div>
          ) : (
            <div className={`${styles.plan} selectable`} data-plan-body>
              <RichText text={plan} />
            </div>
          )}
          <div className={styles.options} role="listbox" aria-label={title} onKeyDown={onKeyDown}>
            {options.map((option, index) => (
              <button
                key={option.optionId}
                ref={(element) => {
                  rows.current[index] = element;
                }}
                type="button"
                role="option"
                aria-selected={index === active}
                tabIndex={index === active ? 0 : -1}
                className={styles.option}
                data-active={index === active || undefined}
                data-reject={isReject(option) || undefined}
                disabled={inert}
                onMouseEnter={() => !inert && setActive(index)}
                onFocus={() => setActive(index)}
                onClick={() => void respond(index)}
              >
                <span className={styles.number} aria-hidden>
                  {index + 1}
                </span>
                <span className={styles.name}>{optionName(option)}</span>
                {index === active && !inert && (
                  <CornerDownLeft
                    size={14}
                    strokeWidth={1.75}
                    className={styles.enter}
                    aria-hidden
                  />
                )}
              </button>
            ))}
          </div>
          {!disabled && (
            <div className={styles.hint} aria-hidden>
              <span>
                <kbd>↑</kbd>
                <kbd>↓</kbd> {t("approval.hintMove")}
              </span>
              <span>
                <kbd>↵</kbd> {t("approval.hintConfirm")}
              </span>
              {reject !== -1 && (
                <span>
                  <kbd>Esc</kbd> {t("approval.hintReject")}
                </span>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
});
