import styles from "./WizardSteps.module.css";

export interface WizardStep {
  readonly id: string;
  readonly label: string;
  /** 这一步已经选好的内容,显示在名字下面。 */
  readonly summary?: string | null;
}

interface WizardStepsProps {
  readonly steps: ReadonlyArray<WizardStep>;
  readonly current: number;
  readonly onSelect: (index: number) => void;
  readonly disabled?: boolean;
  readonly label: string;
}

/** 多步向导的步骤条:当前步高亮,点击可以跳到任意一步(跳之前由调用方校验)。 */
export function WizardSteps({
  steps,
  current,
  onSelect,
  disabled = false,
  label,
}: WizardStepsProps) {
  return (
    <ol className={styles.root} aria-label={label}>
      {steps.map((step, index) => (
        <li key={step.id} className={styles.item}>
          <button
            type="button"
            className={`${styles.step} no-drag`}
            data-current={index === current || undefined}
            data-done={index < current || undefined}
            data-step={step.id}
            aria-current={index === current ? "step" : undefined}
            disabled={disabled}
            onClick={() => onSelect(index)}
          >
            <span className={styles.index}>{index + 1}</span>
            <span className={styles.text}>
              <span className={styles.label}>{step.label}</span>
              {step.summary ? <span className={styles.summary}>{step.summary}</span> : null}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}
