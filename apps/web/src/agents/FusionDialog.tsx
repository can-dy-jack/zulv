import { Check } from "lucide-react";
import { useMemo, useState, type KeyboardEvent } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import {
  FUSION_LABEL,
  fusionAxes,
  initialFusionPick,
  sidekickAfterMainChange,
  type FusionModel,
} from "./fusion.ts";
import { describePricing, modelTranslate } from "./ModelBadges.tsx";
import { pricingTierSymbol } from "./modelInfo.ts";
import styles from "./FusionDialog.module.css";

interface FusionDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** 这个 Provider 所有能选的组合。 */
  readonly combos: ReadonlyArray<FusionModel>;
  /** 线程现在用的模型 id;是其中一个组合时两列预选它,并在它两边打勾。 */
  readonly currentModelId: string | null;
  readonly onPick: (model: FusionModel) => void;
}

/** 选一个 Fusion 组合:左边主模型、右边副模型,没有的搭配置灰(同一个主模型只能搭它有的那些副模型)。 */
export function FusionDialog({
  open,
  onOpenChange,
  combos,
  currentModelId,
  onPick,
}: FusionDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={FUSION_LABEL}
      description={t("model.fusion.hint")}
      variant="wide"
    >
      <FusionChooser
        combos={combos}
        currentModelId={currentModelId}
        onPick={onPick}
        onCancel={() => onOpenChange(false)}
      />
    </Dialog>
  );
}

function FusionChooser({
  combos,
  currentModelId,
  onPick,
  onCancel,
}: Omit<FusionDialogProps, "open" | "onOpenChange"> & { readonly onCancel: () => void }) {
  const { t } = useTranslation();
  const axes = useMemo(() => fusionAxes(combos), [combos]);
  const initial = initialFusionPick(combos, currentModelId);
  const current = combos.find((combo) => combo.id === currentModelId)?.fusion;
  const [main, setMain] = useState<string | null>(initial?.main ?? null);
  const [sidekick, setSidekick] = useState<string | null>(initial?.sidekick ?? null);
  const picked = main === null || sidekick === null ? undefined : axes.modelOf(main, sidekick);
  const available = main === null ? [] : axes.sidekicksOf(main);

  const chooseMain = (next: string) => {
    setMain(next);
    setSidekick(sidekick === null ? null : sidekickAfterMainChange(axes, next, sidekick));
  };

  const pickedPricing = describePricing(picked, modelTranslate(t));

  return (
    <div className={styles.root}>
      <div className={styles.columns}>
        <Column
          label={t("model.fusion.main")}
          items={axes.mains}
          selected={main}
          current={current?.main}
          tagOf={(item) => {
            const sample = combos.find((combo) => combo.fusion.main === item);
            if (sample?.free === true) return { label: t("model.free"), tier: "free" };
            const tier = sample?.pricing?.tier;
            return tier === undefined ? undefined : { label: pricingTierSymbol(tier), tier };
          }}
          onPick={chooseMain}
        />
        <Column
          label={t("model.fusion.sidekick")}
          items={axes.sidekicks}
          selected={sidekick}
          current={current?.sidekick}
          disabledOf={(item) => main === null || !available.includes(item)}
          disabledTitle={t("model.fusion.unavailable")}
          tagOf={(item) => {
            const combo = main === null ? undefined : axes.modelOf(main, item);
            return combo?.pricing?.sidekickFree === true
              ? { label: t("model.free"), tier: "free" }
              : undefined;
          }}
          onPick={setSidekick}
          onActivate={(item) => {
            const model = main === null ? undefined : axes.modelOf(main, item);
            if (model !== undefined) onPick(model);
          }}
        />
      </div>
      <div className={styles.footer}>
        <div className={styles.summaryWrap}>
          <span className={styles.summary} title={picked?.name}>
            {picked?.name ?? ""}
          </span>
          {pickedPricing.length > 0 && (
            <span className={styles.pricing} title={pickedPricing.join("\n")}>
              {pickedPricing.join(" · ")}
            </span>
          )}
        </div>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={picked === undefined}
          onClick={() => picked !== undefined && onPick(picked)}
        >
          {t("model.fusion.confirm")}
        </Button>
      </div>
    </div>
  );
}

interface ColumnProps {
  readonly label: string;
  readonly items: ReadonlyArray<string>;
  readonly selected: string | null;
  /** 线程现在用的那一个(打勾)。 */
  readonly current: string | undefined;
  readonly disabledOf?: (item: string) => boolean;
  readonly disabledTitle?: string;
  readonly tagOf?: (
    item: string,
  ) => { readonly label: string; readonly tier?: "free" | "low" | "medium" | "high" } | undefined;
  readonly onPick: (item: string) => void;
  /** 双击:直接用这一项。 */
  readonly onActivate?: (item: string) => void;
}

/** 一列单选:↑↓ 在能选的项之间移动并选中,Tab 到下一列。 */
function Column({
  label,
  items,
  selected,
  current,
  disabledOf,
  disabledTitle,
  tagOf,
  onPick,
  onActivate,
}: ColumnProps) {
  const enabled = items.filter((item) => disabledOf?.(item) !== true);
  const tabbable = selected !== null && enabled.includes(selected) ? selected : enabled[0];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const at = selected === null ? -1 : enabled.indexOf(selected);
    const next =
      enabled[
        event.key === "ArrowDown" ? Math.min(at + 1, enabled.length - 1) : Math.max(at - 1, 0)
      ];
    if (next === undefined) return;
    event.preventDefault();
    onPick(next);
    event.currentTarget
      .querySelector<HTMLElement>(`[data-item="${CSS.escape(next)}"]`)
      ?.focus({ preventScroll: false });
  };

  return (
    <section className={styles.column}>
      <h3 className={styles.columnTitle}>{label}</h3>
      <div className={styles.list} role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
        {items.map((item) => {
          const disabled = disabledOf?.(item) === true;
          const checked = item === selected;
          const tag = disabled ? undefined : tagOf?.(item);
          return (
            <button
              key={item}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-disabled={disabled || undefined}
              tabIndex={item === tabbable ? 0 : -1}
              className={styles.item}
              data-item={item}
              data-selected={checked || undefined}
              data-disabled-item={disabled || undefined}
              title={disabled ? disabledTitle : item}
              onClick={() => !disabled && onPick(item)}
              onDoubleClick={() => !disabled && onActivate?.(item)}
            >
              <span className={styles.itemName}>{item}</span>
              {tag !== undefined && (
                <span className={styles.itemTag} data-cost-tier={tag.tier}>
                  {tag.label}
                </span>
              )}
              {item === current && (
                <Check size={14} strokeWidth={2} className={styles.check} aria-hidden />
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}
