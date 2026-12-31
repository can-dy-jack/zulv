import { Check, ChevronDown, Search } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Popover } from "../ui/Popover.tsx";
import { isSelected, only, toggleSelection, type Selection } from "./usageSelection.ts";
import type { UsageMark } from "./usageMark.tsx";
import styles from "./UsageMultiFilter.module.css";

export interface UsageOption {
  readonly value: string;
  readonly label: string;
  readonly icon?: ReactNode;
  /** 图标的数据:图表按它画图片。模型没有图标。 */
  readonly mark?: UsageMark;
}

interface Props {
  readonly title: string;
  readonly options: ReadonlyArray<UsageOption>;
  readonly selection: Selection;
  readonly onChange: (selection: Selection) => void;
}

export function UsageMultiFilter({ icon, ...props }: Props & { readonly icon: ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { title, options, selection } = props;
  const picked = options.filter((item) => isSelected(selection, item.value));
  const summary =
    selection === null
      ? t("tokensPage.filter.all")
      : picked.length === 1
        ? picked[0]!.label
        : `${picked.length}/${options.length}`;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="top"
      trigger={
        <Button disabled={!options.length} aria-label={`${title}: ${summary}`}>
          {icon}
          <span className={styles.title}>{title}</span>
          <span
            className={styles.summary}
            data-active={selection !== null || undefined}
            title={selection === null ? summary : picked.map((item) => item.label).join(", ")}
          >
            {summary}
          </span>
          <ChevronDown size={13} />
        </Button>
      }
    >
      <UsageChoices {...props} onPickOnly={() => setOpen(false)} />
    </Popover>
  );
}

interface ChoicesProps extends Props {
  readonly inline?: boolean;
  readonly onPickOnly?: () => void;
  /** 跟着选项一起滚动、排在最后的一块。 */
  readonly footer?: ReactNode;
}

export function UsageChoices({
  title,
  options,
  selection,
  onChange,
  inline,
  onPickOnly,
  footer,
}: ChoicesProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const values = options.map((item) => item.value);
  const picked = values.filter((value) => isSelected(selection, value)).length;
  const search = query.trim().toLowerCase();
  const matches = options.filter(({ label }) => label.toLowerCase().includes(search));
  return (
    <div className={inline ? styles.inline : styles.panel}>
      {(!inline || options.length > 5) && (
        <label className={styles.search}>
          <Search size={14} />
          <input
            type="search"
            value={query}
            placeholder={t("tokensPage.search")}
            aria-label={t("tokensPage.search")}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      )}
      <div className={styles.actions}>
        {inline && <strong>{title}</strong>}
        <span>
          {picked}/{options.length}
        </span>
        <Button
          variant="ghost"
          size="xs"
          disabled={selection === null}
          onClick={() => onChange(null)}
        >
          {t("tokensPage.filter.selectAll")}
        </Button>
        <Button variant="ghost" size="xs" disabled={!picked} onClick={() => onChange(new Set())}>
          {t("tokensPage.clear")}
        </Button>
      </div>
      <div className={styles.list}>
        <div role="group" aria-label={title}>
          {!matches.length && (
            <span className={styles.none}>
              {t(options.length ? "tokensPage.noMatch" : "tokensPage.noData")}
            </span>
          )}
          {matches.map(({ value, label, icon }) => (
            <div className={styles.item} key={value}>
              <button
                type="button"
                role="checkbox"
                aria-checked={isSelected(selection, value)}
                onClick={() => onChange(toggleSelection(selection, values, value))}
              >
                <span className={styles.check}>
                  {isSelected(selection, value) && <Check size={13} />}
                </span>
                {icon}
                <span className={styles.label} title={label}>
                  {label}
                </span>
              </button>
              <Button
                variant="ghost"
                size="xs"
                className={styles.only}
                aria-label={`${t("tokensPage.onlyThis")}: ${label}`}
                onClick={() => {
                  onChange(only(values, value));
                  onPickOnly?.();
                }}
              >
                {t("tokensPage.onlyThis")}
              </Button>
            </div>
          ))}
        </div>
        {footer}
      </div>
    </div>
  );
}
