import type { RuntimeRequest, RuntimeRequestOption } from "@zulv/contracts";
import { CornerDownLeft, ShieldQuestion } from "lucide-react";
import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "../i18n/index.ts";
import styles from "./ApprovalCard.module.css";

interface ApprovalCardProps {
  readonly request: RuntimeRequest;
  readonly onRespond: (request: RuntimeRequest, optionId: string) => Promise<void>;
  /** 没有写权限的(只读)连接只能看,不能批准或拒绝。 */
  readonly disabled?: boolean;
  /** 出现时把焦点拿过来(只给第一张卡):输入框里正在写东西时不抢。 */
  readonly autoFocus?: boolean;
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
 * 每个请求都必须能被拒绝,不做"自动批准"。
 */
export const ApprovalCard = memo(function ApprovalCard({
  request,
  onRespond,
  disabled = false,
  autoFocus = false,
}: ApprovalCardProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const options = request.options;
  const [active, setActive] = useState(() => defaultIndex(options));
  const rows = useRef<Array<HTMLButtonElement | null>>([]);
  const inert = busy || disabled;
  const reject = rejectIndex(options);

  const rootRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (autoFocus && !disabled && focusIsFree())
      rows.current[defaultIndex(options)]?.focus({ preventScroll: true });
    // 回答完卡片消失:焦点还在卡片里就交回输入框,不掉到 body 上
    const root = rootRef.current;
    return () => {
      if (root?.contains(document.activeElement))
        document.querySelector<HTMLTextAreaElement>("textarea[data-composer]")?.focus();
    };
    // 只在卡片出现时拿一次焦点
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function respond(index: number) {
    const option = options[index];
    if (option === undefined || inert) return;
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

  return (
    <div
      ref={rootRef}
      className={styles.root}
      role="group"
      aria-label={t("approval.title")}
      data-busy={busy || undefined}
    >
      <div className={styles.head}>
        <ShieldQuestion size={16} strokeWidth={1.75} aria-hidden />
        <span>{t("approval.title")}</span>
      </div>
      <div className={`${styles.subject} selectable`}>{request.title}</div>
      <div
        className={styles.options}
        role="listbox"
        aria-label={t("approval.title")}
        onKeyDown={onKeyDown}
      >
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
            <span className={styles.name}>{option.name}</span>
            {index === active && !inert && (
              <CornerDownLeft size={14} strokeWidth={1.75} className={styles.enter} aria-hidden />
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
    </div>
  );
});
