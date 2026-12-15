import type {
  AcpRegistryAgent,
  AgentInfo,
  AgentIsolationInfo,
  AgentKind,
  AgentList,
  AgentProfile,
} from "@zulv/contracts";
import { ChevronRight, Info, Search, Terminal } from "lucide-react";
import { useEffect, useState } from "react";
import { addAgent, searchAcpRegistry } from "../agents/agents.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { WizardSteps } from "../ui/WizardSteps.tsx";
import {
  defaultProfileFor,
  deriveAgentId,
  envFromRows,
  pickNextInstanceColor,
  pickRegistryPreview,
  registryBase,
  suggestedExtraName,
  takenIds,
  validateAgentId,
  validateProfile,
  type EnvRow,
  type RegistryPreview,
} from "./addProvider.ts";
import styles from "./AddProviderDialog.module.css";
import { AgentAuthSection } from "./AgentAuthSection.tsx";
import { CommandDialog } from "./CommandDialog.tsx";
import { EnvEditor } from "./EnvEditor.tsx";
import { InstallRow } from "./InstallRow.tsx";
import { InstanceColorPicker } from "./InstanceColorPicker.tsx";
import { ProfileEditor } from "./ProfileEditor.tsx";
import { RegistryDialog } from "./RegistryDialog.tsx";

const COMMAND = ":command";
const REGISTRY = ":registry";

export type AddProviderTarget =
  | { readonly source: "builtin"; readonly base: string }
  | {
      readonly source: "registry";
      readonly base: string;
      readonly name: string;
      readonly isolation?: AgentIsolationInfo;
    };

interface RegistryTarget {
  readonly id: string;
  readonly name: string;
  readonly isolation?: AgentIsolationInfo;
}

interface AddProviderDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly list: AgentList;
  /** 从详情页点"添加账号"进入时预选目标并直达名称/隔离步骤。 */
  readonly initialTarget?: AddProviderTarget;
  /** 添加成功后调用,参数是新实例的 id。 */
  readonly onCreated: (agentId: string) => void;
}

/** 内置预设里能在向导里选的:默认槽(`builtin`),不含演示。 */
const presetsOf = (list: AgentList): AgentInfo[] =>
  list.agents.filter((agent) => agent.builtin && agent.id !== "demo");

/**
 * 添加 Provider 向导(照 Dispatch 的 AddProviderInstanceDialog):第一步选 Provider
 * (内置预设或本地命令),第二步设名称、实例 ID 和环境变量。同一种 Provider 可以加多份。
 */
export function AddProviderDialog({
  open,
  onOpenChange,
  list,
  initialTarget,
  onCreated,
}: AddProviderDialogProps) {
  const { t } = useTranslation();
  const presets = presetsOf(list);
  const [step, setStep] = useState(initialTarget === undefined ? 0 : 1);
  const [registryOpen, setRegistryOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [choice, setChoice] = useState<string>(
    initialTarget === undefined
      ? (presets[0]?.id ?? COMMAND)
      : initialTarget.source === "registry"
        ? REGISTRY
        : initialTarget.base,
  );
  const [name, setName] = useState<string | null>(null);
  const [idOverride, setIdOverride] = useState<string | null>(null);
  const [profileOverride, setProfileOverride] = useState<AgentProfile | null>(null);
  const [colorOverride, setColorOverride] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [env, setEnv] = useState<ReadonlyArray<EnvRow>>([]);
  const [registryAgent, setRegistryAgent] = useState<RegistryTarget | null>(
    initialTarget?.source === "registry"
      ? {
          id: initialTarget.base,
          name: initialTarget.name,
          ...(initialTarget.isolation === undefined ? {} : { isolation: initialTarget.isolation }),
        }
      : null,
  );
  const [registryPreview, setRegistryPreview] = useState<RegistryPreview | null>(null);
  const [kind, setKind] = useState<AgentKind>("acp");
  const [command, setCommand] = useState("");
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    searchAcpRegistry("", 200).then(
      (result) => {
        if (!active) return;
        setRegistryPreview(pickRegistryPreview(result.agents, result.total));
      },
      () => {
        // 离线或拉不到索引时退回静态兜底图标
      },
    );
    return () => {
      active = false;
    };
  }, [open]);

  const previewIcons = registryPreview?.icons ?? [];
  const previewOverflow =
    registryPreview !== null && registryPreview.overflow > 0
      ? `+${registryPreview.overflow}`
      : null;

  const isCommand = choice === COMMAND;
  const isRegistry = registryAgent !== null && choice === REGISTRY;
  const preset = presets.find((agent) => agent.id === choice);
  const defaultName = isRegistry ? registryAgent.name : (preset?.name ?? "");
  const siblings = isCommand
    ? []
    : isRegistry
      ? list.agents.filter(
          (agent) => agent.source === "registry" && agent.base === registryAgent.id,
        )
      : list.agents.filter(
          (agent) =>
            agent.listed &&
            agent.source === "builtin" &&
            (agent.id === choice || agent.base === choice),
        );
  // 同品牌已有实例时,预填不重名的默认名称(例如 "Codex 2"),避免建出两个同名的实例
  const suggestedName =
    !isCommand && siblings.length > 0
      ? suggestedExtraName(
          defaultName,
          siblings.map((agent) => agent.name),
        )
      : defaultName;
  const label = name ?? suggestedName;
  const taken = takenIds(list, isCommand || isRegistry ? null : choice);
  const idBase = isRegistry ? registryBase(registryAgent.id) : isCommand ? "custom" : choice;
  const id = idOverride ?? deriveAgentId(idBase, label, defaultName, taken);
  const idProblem = validateAgentId(id, taken);
  const isolation = isCommand
    ? undefined
    : isRegistry
      ? registryAgent.isolation
      : preset?.isolation;
  const isEnablingDefaultSlot =
    !isCommand && !isRegistry && preset !== undefined && id === preset.id;
  const isExtraInstance = !isCommand && (isRegistry ? siblings.length > 0 : !isEnablingDefaultSlot);
  const suggestedColor = isExtraInstance
    ? pickNextInstanceColor(siblings.map((agent) => agent.color))
    : null;
  const effectiveColor = colorOverride ?? suggestedColor;
  const profile = profileOverride ?? defaultProfileFor({ isolation, isExtraInstance });
  const effectiveProfile =
    isEnablingDefaultSlot && profile.mode === "managed" ? { mode: "default" as const } : profile;
  const profileProblem = validateProfile(effectiveProfile);
  // 能在应用内登录的(ACP)才有第三步;pi 之类的添加完就结束
  const hasAuth = isRegistry || (isCommand ? kind === "acp" : preset?.kind === "acp");
  const created =
    createdId === null ? undefined : list.agents.find((agent) => agent.id === createdId);
  const commandMissing = isCommand && command.trim() === "";
  const nameMissing = isCommand && label.trim() === "";
  // 支持自动隔离的 Provider 默认把实例 ID 和环境变量收进"高级设置",聚焦"起名 → 隔离方式 → 登录"
  const collapseAdvanced = isolation?.supported === true;
  const showAdvanced =
    !collapseAdvanced ||
    advancedOpen ||
    env.length > 0 ||
    idOverride !== null ||
    (attempted && idProblem !== null);

  const reset = () => {
    setName(null);
    setIdOverride(null);
    setProfileOverride(null);
    setColorOverride(null);
    setAdvancedOpen(false);
    setEnv([]);
    setAttempted(false);
    setError(null);
  };

  const pick = (next: string) => {
    if (next === choice) return;
    setChoice(next);
    setRegistryAgent(null);
    reset();
  };

  const pickRegistry = (agent: AcpRegistryAgent) => {
    setRegistryOpen(false);
    if (!(choice === REGISTRY && registryAgent?.id === agent.id)) {
      setChoice(REGISTRY);
      setRegistryAgent({
        id: agent.id,
        name: agent.name,
        ...(agent.isolation === undefined ? {} : { isolation: agent.isolation }),
      });
      reset();
    }
    setStep(1);
  };

  const confirmCommand = () => {
    setCommandOpen(false);
    pick(COMMAND);
    setStep(1);
  };

  const goto = (index: number) => {
    if (busy || createdId !== null) return;
    if (index > 0 && commandMissing) return;
    setStep(index);
  };

  const submit = async () => {
    setAttempted(true);
    setError(null);
    if (idProblem !== null || nameMissing || profileProblem !== null) return;
    const parsed = envFromRows(env);
    if (parsed.problem !== null) {
      setAdvancedOpen(true);
      setError(t(parsed.problem === "name" ? "agents.env.invalidName" : "agents.env.duplicate"));
      return;
    }
    const profileParam =
      isolation?.supported === true && effectiveProfile.mode !== "default"
        ? { profile: effectiveProfile }
        : {};
    const colorParam = effectiveColor === null ? {} : { color: effectiveColor };
    setBusy(true);
    try {
      const added = await addAgent(
        isCommand
          ? {
              source: "command",
              agentId: id,
              name: label.trim(),
              kind,
              command,
              env: parsed.env,
              ...colorParam,
            }
          : isRegistry
            ? {
                source: "registry",
                base: registryAgent.id,
                agentId: id,
                name: label.trim() === "" ? suggestedName : label.trim(),
                env: parsed.env,
                ...profileParam,
                ...colorParam,
              }
            : {
                source: "builtin",
                base: choice,
                agentId: id,
                name: label.trim() === "" ? suggestedName : label.trim(),
                env: parsed.env,
                ...profileParam,
                ...colorParam,
              },
      );
      onCreated(added.id);
      if (hasAuth) {
        setCreatedId(added.id);
        setStep(2);
      } else onOpenChange(false);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  const presetCountOf = (presetId: string) =>
    list.agents.filter(
      (candidate) =>
        candidate.listed &&
        candidate.source === "builtin" &&
        (candidate.id === presetId || candidate.base === presetId),
    ).length;

  const presetCard = (agent: AgentInfo) => {
    const count = presetCountOf(agent.id);
    return (
      <button
        key={agent.id}
        type="button"
        role="radio"
        aria-checked={choice === agent.id}
        className={`${styles.card} no-drag`}
        data-preset={agent.id}
        onClick={() => pick(agent.id)}
      >
        <ProviderIcon agent={agent} size="md" />
        <span className={styles.cardName}>{agent.name}</span>
        {count > 0 && (
          <span className={styles.cardTag}>
            {count > 1
              ? t("agents.wizard.registry.addedCount", { count })
              : t("agents.wizard.added")}
          </span>
        )}
      </button>
    );
  };

  const steps = [
    { id: "provider", label: t("agents.wizard.stepProvider") },
    { id: "identity", label: t("agents.wizard.stepIdentity") },
    ...(hasAuth ? [{ id: "signin", label: t("agents.wizard.stepSignIn") }] : []),
  ];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !busy && onOpenChange(next)}
      title={t("agents.wizard.title")}
      description={t("agents.wizard.description")}
      variant="wide"
      nested
      opaque
    >
      <div className={styles.root}>
        {step > 0 && (
          <WizardSteps
            label={t("agents.wizard.steps")}
            steps={steps}
            current={step}
            onSelect={goto}
            disabled={busy || createdId !== null}
          />
        )}

        {step === 0 && (
          <div className={styles.panel}>
            <div className={styles.groupRow}>
              <span className={styles.groupLabel}>{t("agents.builtin")}</span>
              <Tooltip
                side="bottom"
                align="start"
                trigger={
                  <button
                    type="button"
                    className={`${styles.tipIcon} no-drag`}
                    aria-label={t("agents.wizard.builtinHint")}
                  >
                    <Info size={13} strokeWidth={1.75} aria-hidden />
                  </button>
                }
              >
                {t("agents.wizard.builtinHint")}
              </Tooltip>
            </div>
            <div className={styles.grid}>
              <div
                role="radiogroup"
                aria-label={t("agents.wizard.stepProvider")}
                className={styles.contents}
              >
                {presets.map(presetCard)}
              </div>
              <button
                type="button"
                className={`${styles.card} no-drag`}
                aria-haspopup="dialog"
                data-selected={isCommand || undefined}
                data-preset={COMMAND}
                onClick={() => setCommandOpen(true)}
              >
                <Terminal size={16} strokeWidth={1.75} aria-hidden />
                <span className={styles.cardName}>{t("agents.wizard.localCommand")}</span>
                {isCommand ? (
                  <span className={styles.cardTag}>{command.trim()}</span>
                ) : (
                  <ChevronRight
                    size={14}
                    strokeWidth={1.75}
                    aria-hidden
                    className={styles.chevronRight}
                  />
                )}
              </button>
            </div>
            <button
              type="button"
              className={`${styles.registryCard} no-drag`}
              aria-haspopup="dialog"
              data-selected={isRegistry || undefined}
              data-registry-entry
              onClick={() => setRegistryOpen(true)}
            >
              <span className={styles.registryLead}>
                <span className={styles.registryIcon} aria-hidden>
                  <Search size={16} strokeWidth={1.75} />
                </span>
                <span className={styles.registryText}>
                  <span className={styles.registryHead}>
                    <span className={styles.registryTitle}>
                      {t("agents.wizard.registry.title")}
                    </span>
                    <Tooltip
                      side="top"
                      align="start"
                      trigger={
                        <button
                          type="button"
                          className={`${styles.tipIcon} no-drag`}
                          aria-label={t("agents.wizard.registryHint")}
                        >
                          <Info size={13} strokeWidth={1.75} aria-hidden />
                        </button>
                      }
                    >
                      {t("agents.wizard.registryHint")}
                    </Tooltip>
                    {isRegistry ? (
                      <span className={styles.registryPicked}>{registryAgent.name}</span>
                    ) : (
                      registryPreview !== null &&
                      registryPreview.all > 0 && (
                        <span className={styles.registryCount}>
                          {t("agents.wizard.registry.availableCount", {
                            count: registryPreview.all,
                            verified: registryPreview.total,
                          })}
                        </span>
                      )
                    )}
                  </span>
                  <span className={styles.registrySubtitle}>
                    {t("agents.wizard.registry.subtitle")}
                  </span>
                </span>
              </span>
              <span className={styles.registryTrail} aria-hidden>
                {previewIcons.length > 0 && (
                  <span className={styles.iconStack}>
                    {previewIcons.map((agent) => (
                      <span key={agent.id} className={styles.iconChip}>
                        <ProviderIcon agent={agent} size="xs" />
                      </span>
                    ))}
                    {previewOverflow !== null && (
                      <span className={styles.countChip}>{previewOverflow}</span>
                    )}
                  </span>
                )}
                <ChevronRight size={15} strokeWidth={1.75} className={styles.chevronRight} />
              </span>
            </button>
          </div>
        )}

        {step === 1 && (
          <div className={styles.panel}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>{t("agents.name")}</span>
              <input
                value={label}
                placeholder={
                  isExtraInstance && defaultName !== ""
                    ? t("agents.wizard.extraNamePlaceholder", { name: defaultName })
                    : t("agents.namePlaceholder")
                }
                autoFocus
                onChange={(event) => setName(event.target.value)}
              />
              {attempted && nameMissing && (
                <span className="form-error">{t("agents.wizard.nameRequired")}</span>
              )}
            </label>

            {isExtraInstance && (
              <div className={styles.field}>
                <span className={styles.fieldLabel}>{t("agents.color.title")}</span>
                <span className={styles.hint}>{t("agents.color.wizardHint")}</span>
                <div>
                  <InstanceColorPicker
                    value={effectiveColor}
                    align="start"
                    onChange={setColorOverride}
                    disabled={busy}
                  />
                </div>
              </div>
            )}

            {!isCommand && (isolation?.supported === true || isExtraInstance) && (
              <div className={styles.field}>
                <span className={styles.fieldLabel}>{t("agents.profile.title")}</span>
                <ProfileEditor
                  isolation={isolation}
                  value={effectiveProfile}
                  onChange={setProfileOverride}
                  allowManaged={!isEnablingDefaultSlot}
                  isExtraInstance={isExtraInstance}
                  problem={profileProblem}
                  showProblem={attempted}
                  disabled={busy}
                />
              </div>
            )}

            {collapseAdvanced && (
              <button
                type="button"
                className={`${styles.advancedToggle} no-drag`}
                aria-expanded={showAdvanced}
                onClick={() => setAdvancedOpen(!showAdvanced)}
              >
                <ChevronRight
                  size={13}
                  strokeWidth={1.75}
                  className={styles.advancedChevron}
                  aria-hidden
                />
                {t("agents.wizard.advanced")}
              </button>
            )}

            {showAdvanced && (
              <>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>{t("agents.wizard.instanceId")}</span>
                  <input
                    className={styles.mono}
                    value={id}
                    spellCheck={false}
                    aria-invalid={idProblem !== null || undefined}
                    onChange={(event) => setIdOverride(event.target.value)}
                  />
                  <span className={styles.hint}>{t("agents.wizard.instanceIdHint")}</span>
                  {idProblem !== null && (idOverride !== null || attempted) && (
                    <span className="form-error" role="alert">
                      {t(`agents.wizard.id.${idProblem}`)}
                    </span>
                  )}
                </label>
                <div className={styles.field}>
                  <span className={styles.fieldLabel}>{t("agents.env.title")}</span>
                  <span className={styles.hint}>{t("agents.env.hint")}</span>
                  <EnvEditor rows={env} onChange={setEnv} disabled={busy} />
                </div>
              </>
            )}
          </div>
        )}

        {step === 2 && created !== undefined && (
          <div className={styles.panel}>
            <div className={styles.rows}>
              <InstallRow agent={created} />
              <AgentAuthSection agent={created} />
            </div>
          </div>
        )}

        {error !== null && <div className="form-error">{error}</div>}

        <div className={styles.footer}>
          {step === 2 ? (
            <Button
              variant={created?.auth === "authenticated" ? "primary" : "outline"}
              size="sm"
              onClick={() => onOpenChange(false)}
            >
              {created?.auth === "authenticated"
                ? t("agents.wizard.done")
                : t("agents.wizard.skipSignIn")}
            </Button>
          ) : (
            <>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => (step === 0 ? onOpenChange(false) : setStep(step - 1))}
              >
                {step === 0 ? t("common.cancel") : t("agents.wizard.back")}
              </Button>
              {step === 0 ? (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={commandMissing}
                  onClick={() => goto(1)}
                >
                  {t("agents.wizard.next")}
                </Button>
              ) : (
                <Button variant="primary" size="sm" disabled={busy} onClick={() => void submit()}>
                  {busy
                    ? t("agents.wizard.adding")
                    : hasAuth
                      ? t("agents.wizard.continueToSignIn")
                      : t("agents.wizard.addInstance")}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
      <RegistryDialog
        open={registryOpen}
        onOpenChange={setRegistryOpen}
        list={list}
        selectedId={isRegistry ? registryAgent.id : null}
        onPicked={pickRegistry}
      />
      <CommandDialog
        open={commandOpen}
        onOpenChange={setCommandOpen}
        kind={kind}
        onKindChange={setKind}
        command={command}
        onCommandChange={setCommand}
        onConfirm={confirmCommand}
      />
    </Dialog>
  );
}
