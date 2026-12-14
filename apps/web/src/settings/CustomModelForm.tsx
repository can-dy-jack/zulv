import type { AgentModel } from "@zulv/contracts";
import { useState, type ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Select } from "../ui/Select.tsx";
import styles from "./CustomModelForm.module.css";
import {
  draftFromModel,
  emptyDraft,
  modelFromDraft,
  type ModelDraft,
  type Tri,
} from "./customModel.ts";

interface CustomModelFormProps {
  /** 编辑时传入要改的模型(id 不能改);不传是新增。 */
  readonly initial?: AgentModel | undefined;
  readonly onSubmit: (model: AgentModel) => void;
  readonly onCancel: () => void;
}

function Field({
  label,
  wide = false,
  children,
}: {
  readonly label: string;
  readonly wide?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className={styles.field} data-wide={wide || undefined}>
      <span className={styles.label}>{label}</span>
      {children}
    </div>
  );
}

/** 手动添加 / 编辑一个模型:id 必填,其余(显示名、描述、上下文、输出上限、模态、思考)都是可选的。 */
export function CustomModelForm({ initial, onSubmit, onCancel }: CustomModelFormProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<ModelDraft>(() =>
    initial === undefined ? emptyDraft : draftFromModel(initial),
  );
  const [invalid, setInvalid] = useState<"contextWindow" | "maxOutput" | "contextWindows" | null>(
    null,
  );
  const editing = initial !== undefined;
  const set = (patch: Partial<ModelDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setInvalid(null);
  };
  const triOptions: ReadonlyArray<{ value: Tri; label: string }> = [
    { value: "unknown", label: t("agents.models.form.unknown") },
    { value: "yes", label: t("agents.models.form.yes") },
    { value: "no", label: t("agents.models.form.no") },
  ];
  const moreFilled =
    draft.contextWindow !== "" ||
    draft.maxOutput !== "" ||
    draft.contextWindows !== "" ||
    draft.imageInput !== "unknown" ||
    draft.imageOutput !== "unknown" ||
    draft.reasoning !== "unknown" ||
    draft.thinkingLevels !== "";

  const submit = () => {
    if (draft.id.trim() === "") return;
    const result = modelFromDraft(draft, initial);
    if (result.ok) onSubmit(result.model);
    else setInvalid(result.field);
  };

  return (
    <form
      className={styles.form}
      data-model-form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className={styles.grid}>
        <Field label={t("agents.models.form.id")} wide>
          <input
            autoFocus={!editing}
            aria-label={t("agents.models.form.id")}
            placeholder={t("agents.models.customPlaceholder")}
            value={draft.id}
            disabled={editing}
            spellCheck={false}
            onChange={(event) => set({ id: event.target.value })}
          />
        </Field>
        <Field label={t("agents.models.form.name")}>
          <input
            autoFocus={editing}
            aria-label={t("agents.models.form.name")}
            placeholder={t("agents.models.form.namePlaceholder")}
            value={draft.name}
            onChange={(event) => set({ name: event.target.value })}
          />
        </Field>
        <Field label={t("agents.models.form.description")}>
          <input
            aria-label={t("agents.models.form.description")}
            value={draft.description}
            onChange={(event) => set({ description: event.target.value })}
          />
        </Field>
      </div>
      <details className={styles.more} open={editing && moreFilled}>
        <summary>{t("agents.models.form.more")}</summary>
        <div className={styles.grid}>
          <Field label={t("agents.models.form.contextWindow")}>
            <input
              aria-label={t("agents.models.form.contextWindow")}
              aria-invalid={invalid === "contextWindow" || undefined}
              placeholder={t("agents.models.form.tokensPlaceholder")}
              value={draft.contextWindow}
              inputMode="text"
              onChange={(event) => set({ contextWindow: event.target.value })}
            />
          </Field>
          <Field label={t("agents.models.form.maxOutput")}>
            <input
              aria-label={t("agents.models.form.maxOutput")}
              aria-invalid={invalid === "maxOutput" || undefined}
              placeholder={t("agents.models.form.tokensPlaceholder")}
              value={draft.maxOutput}
              onChange={(event) => set({ maxOutput: event.target.value })}
            />
          </Field>
          <Field label={t("agents.models.form.contextWindows")} wide>
            <input
              aria-label={t("agents.models.form.contextWindows")}
              aria-invalid={invalid === "contextWindows" || undefined}
              placeholder={t("agents.models.form.contextWindowsPlaceholder")}
              value={draft.contextWindows}
              spellCheck={false}
              onChange={(event) => set({ contextWindows: event.target.value })}
            />
          </Field>
          <Field label={t("agents.models.form.imageInput")}>
            <Select
              label={t("agents.models.form.imageInput")}
              value={draft.imageInput}
              options={triOptions}
              onChange={(value) => set({ imageInput: value as Tri })}
            />
          </Field>
          <Field label={t("agents.models.form.imageOutput")}>
            <Select
              label={t("agents.models.form.imageOutput")}
              value={draft.imageOutput}
              options={triOptions}
              onChange={(value) => set({ imageOutput: value as Tri })}
            />
          </Field>
          <Field label={t("agents.models.form.reasoning")}>
            <Select
              label={t("agents.models.form.reasoning")}
              value={draft.reasoning}
              options={triOptions}
              onChange={(value) => set({ reasoning: value as Tri })}
            />
          </Field>
          <Field label={t("agents.models.form.thinkingLevels")}>
            <input
              aria-label={t("agents.models.form.thinkingLevels")}
              placeholder={t("agents.models.form.thinkingLevelsPlaceholder")}
              value={draft.thinkingLevels}
              spellCheck={false}
              onChange={(event) => set({ thinkingLevels: event.target.value })}
            />
          </Field>
        </div>
      </details>
      {invalid !== null && (
        <div className="form-error">
          {t(
            invalid === "contextWindow"
              ? "agents.models.form.invalidContext"
              : invalid === "maxOutput"
                ? "agents.models.form.invalidOutput"
                : "agents.models.form.invalidContextWindows",
          )}
        </div>
      )}
      <div className={styles.actions}>
        <Button type="submit" size="sm" variant="primary" disabled={draft.id.trim() === ""}>
          {editing ? t("agents.save") : t("agents.models.customAdd")}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}
