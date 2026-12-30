import { Plus, X } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { newEnvRow, type EnvRow } from "./addProvider.ts";
import styles from "./EnvEditor.module.css";

interface EnvEditorProps {
  readonly rows: ReadonlyArray<EnvRow>;
  readonly onChange: (rows: ReadonlyArray<EnvRow>) => void;
  readonly disabled?: boolean;
  /** 不是环境变量时(请求头)换掉名字一栏的文案。 */
  readonly labels?: {
    readonly name: string;
    readonly namePlaceholder: string;
    readonly remove: string;
    readonly add: string;
  };
}

/** 环境变量编辑器:一行一个名字/值,值默认遮住(常常是密钥);空名字的行保存时丢掉。 */
export function EnvEditor({ rows, onChange, disabled = false, labels }: EnvEditorProps) {
  const { t } = useTranslation();
  const text = labels ?? {
    name: t("agents.env.name"),
    namePlaceholder: t("agents.env.namePlaceholder"),
    remove: t("agents.env.remove"),
    add: t("agents.env.add"),
  };
  const update = (key: number, patch: Partial<Pick<EnvRow, "name" | "value">>) =>
    onChange(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  return (
    <div className={styles.root}>
      {rows.map((row) => (
        <div key={row.key} className={styles.row} data-env-row>
          <input
            className={styles.name}
            aria-label={text.name}
            placeholder={text.namePlaceholder}
            value={row.name}
            disabled={disabled}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => update(row.key, { name: event.target.value })}
          />
          <input
            className={styles.value}
            type="password"
            aria-label={t("agents.env.value")}
            placeholder={t("agents.env.valuePlaceholder")}
            value={row.value}
            disabled={disabled}
            autoComplete="off"
            onChange={(event) => update(row.key, { value: event.target.value })}
          />
          <Button
            size="xs"
            variant="ghost"
            icon
            disabled={disabled}
            aria-label={text.remove}
            title={text.remove}
            onClick={() => onChange(rows.filter((candidate) => candidate.key !== row.key))}
          >
            <X size={12} strokeWidth={1.75} aria-hidden />
          </Button>
        </div>
      ))}
      <div>
        <Button
          size="xs"
          variant="ghost"
          disabled={disabled}
          onClick={() => onChange([...rows, newEnvRow()])}
        >
          <Plus size={12} strokeWidth={1.75} aria-hidden />
          {text.add}
        </Button>
      </div>
    </div>
  );
}
