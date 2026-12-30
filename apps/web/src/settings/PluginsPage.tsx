import {
  isScratchProject,
  type ManualMcpServer,
  type PluginHookRun,
  type PluginInfo,
  type PluginPreview,
  type PluginServerInfo,
  type PluginSource,
} from "@zulv/contracts";
import {
  ChevronRight,
  Globe,
  Pencil,
  Plus,
  Puzzle,
  RefreshCw,
  Server,
  Settings2,
  Terminal,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useDateTimeFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { useStore } from "../state/hooks.ts";
import { connection, shell } from "../state/runtime.ts";
import { Alert } from "../ui/Alert.tsx";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Select } from "../ui/Select.tsx";
import { Switch } from "../ui/Switch.tsx";
import { newEnvRow, type EnvRow } from "./addProvider.ts";
import { EnvEditor } from "./EnvEditor.tsx";
import {
  argsFromText,
  argsToText,
  checkPairs,
  effectSource,
  effectText,
  isValidManualName,
  projectModeOf,
  sortPlugins,
  type ProjectMode,
} from "./pluginView.ts";
import styles from "./PluginsPage.module.css";

/** 设置 → 插件:装、开关、按项目覆盖、给 MCP 服务补密钥、手动添加 MCP 服务。只有 admin 能看到。 */
export function PluginsPage() {
  const { t } = useTranslation();
  const [plugins, setPlugins] = useState<ReadonlyArray<PluginInfo> | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [installing, setInstalling] = useState<{ preview?: PluginPreview } | null>(null);
  const [manual, setManual] = useState<{ plugin?: PluginInfo } | null>(null);
  const [configuring, setConfiguring] = useState<{
    plugin: PluginInfo;
    server: PluginServerInfo;
  } | null>(null);
  const [removing, setRemoving] = useState<PluginInfo | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(() => {
    connection.request("listPlugins").then(
      (list) => {
        setPlugins(list.plugins);
        setLoadError(null);
      },
      (reason: unknown) => setLoadError(errorText(reason)),
    );
  }, []);
  useEffect(load, [load]);

  const replace = (info: PluginInfo) =>
    setPlugins((current) =>
      current === null
        ? [info]
        : current.some((item) => item.name === info.name)
          ? current.map((item) => (item.name === info.name ? info : item))
          : [...current, info],
    );

  const act = async (run: () => Promise<PluginInfo | void>) => {
    setActionError(null);
    try {
      const info = await run();
      if (info !== undefined) replace(info);
    } catch (reason) {
      setActionError(errorText(reason));
    }
  };

  const toggle = (name: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const sorted = useMemo(() => (plugins === null ? [] : sortPlugins(plugins)), [plugins]);

  return (
    <div className={styles.root}>
      <div className={styles.toolbar}>
        <p className={styles.intro}>{t("plugins.intro")}</p>
        <div className={styles.toolbarActions}>
          <Button size="sm" variant="outline" onClick={() => setManual({})}>
            <Server size={14} strokeWidth={1.75} aria-hidden />
            {t("plugins.addServer")}
          </Button>
          <Button size="sm" variant="primary" onClick={() => setInstalling({})}>
            <Plus size={14} strokeWidth={1.75} aria-hidden />
            {t("plugins.add")}
          </Button>
        </div>
      </div>
      {loadError !== null && (
        <Alert
          tone="danger"
          title={t("plugins.loadError")}
          description={loadError}
          action={
            <Button size="xs" variant="outline" onClick={load}>
              {t("common.retry")}
            </Button>
          }
        />
      )}
      {actionError !== null && <Alert tone="danger" title={actionError} />}
      {plugins === null && loadError === null && (
        <div className={styles.empty}>{t("common.loading")}</div>
      )}
      <ul className={styles.list}>
        {sorted.map((plugin) => (
          <PluginCard
            key={plugin.name}
            plugin={plugin}
            expanded={expanded.has(plugin.name)}
            onToggle={() => toggle(plugin.name)}
            onEnabledChange={(enabled) =>
              act(() => connection.request("setPluginEnabled", { name: plugin.name, enabled }))
            }
            onAutoApproveChange={(autoApprove) =>
              act(() =>
                connection.request("setPluginAutoApprove", { name: plugin.name, autoApprove }),
              )
            }
            onFailClosedChange={(failClosed) =>
              act(() =>
                connection.request("setPluginFailClosed", { name: plugin.name, failClosed }),
              )
            }
            onProjectChange={(projectId, mode) =>
              act(() =>
                connection.request("setPluginProject", {
                  name: plugin.name,
                  projectId,
                  enabled: mode === "inherit" ? null : mode === "on",
                }),
              )
            }
            onConfigure={(server) => setConfiguring({ plugin, server })}
            onUpdate={() =>
              act(async () => {
                const preview = await connection.request("previewPluginUpdate", {
                  name: plugin.name,
                });
                setInstalling({ preview });
              })
            }
            onEdit={() => setManual({ plugin })}
            onRemove={() => setRemoving(plugin)}
          />
        ))}
      </ul>
      {plugins !== null && sorted.length <= 1 && (
        <div className={styles.empty}>{t("plugins.empty")}</div>
      )}
      <p className={styles.note}>{t("plugins.supportNote")}</p>

      {installing !== null && (
        <InstallDialog
          {...(installing.preview === undefined ? {} : { preview: installing.preview })}
          onClose={() => setInstalling(null)}
          onInstalled={(info) => {
            replace(info);
            setInstalling(null);
            setExpanded((current) => new Set(current).add(info.name));
          }}
        />
      )}
      {manual !== null && (
        <ManualServerDialog
          {...(manual.plugin === undefined ? {} : { plugin: manual.plugin })}
          onClose={() => setManual(null)}
          onSaved={(info) => {
            replace(info);
            setManual(null);
          }}
        />
      )}
      {configuring !== null && (
        <ServerConfigDialog
          plugin={configuring.plugin}
          server={configuring.server}
          onClose={() => setConfiguring(null)}
          onSaved={(info) => {
            replace(info);
            setConfiguring(null);
          }}
        />
      )}
      {removing !== null && (
        <RemoveDialog
          plugin={removing}
          onClose={() => setRemoving(null)}
          onRemoved={() => {
            setPlugins((current) => current?.filter((item) => item.name !== removing.name) ?? null);
            setRemoving(null);
          }}
        />
      )}
    </div>
  );
}

/** PreToolUse / PostToolUse 已经接入的 Provider(和服务端 `plugins/deliver.ts` 一致,实测过的才写)。 */
const TOOL_HOOK_PROVIDERS =
  "Claude Code, Codex, pi, Qoder, omp, opencode 2, DeepSeek, Factory Droid";
/** 按 agent 自己的方式加载技能的 Provider(`deliver.ts` 里 `nativeSkills` 的那些),其余的走 zulv 的 skill 工具。 */
const NATIVE_SKILL_PROVIDERS = "Claude Code, Codex, pi, Qoder, omp, opencode 2, DeepSeek";

const ORIGIN_LABEL = {
  builtin: "plugins.builtin",
  manual: "plugins.manual",
  git: "plugins.originGit",
  npm: "plugins.originNpm",
  directory: "plugins.originDirectory",
} as const;

/** 固定到的版本怎么写:Git 是短提交号,npm 是 `包名@版本`。 */
function RevisionText({
  origin,
  revision,
}: {
  readonly origin: PluginInfo["origin"];
  readonly revision: string | undefined;
}) {
  const { t } = useTranslation();
  if (revision === undefined) return null;
  return (
    <span className={styles.meta}>
      {origin.kind === "npm"
        ? t("plugins.install.npmResolved", { spec: revision })
        : t("plugins.install.commit", { commit: revision.slice(0, 10) })}
    </span>
  );
}

interface PluginCardProps {
  readonly plugin: PluginInfo;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onEnabledChange: (enabled: boolean) => void;
  readonly onFailClosedChange: (failClosed: boolean) => void;
  readonly onAutoApproveChange: (autoApprove: boolean) => void;
  readonly onProjectChange: (projectId: string, mode: ProjectMode) => void;
  readonly onConfigure: (server: PluginServerInfo) => void;
  readonly onUpdate: () => void;
  readonly onEdit: () => void;
  readonly onRemove: () => void;
}

function PluginCard({
  plugin,
  expanded,
  onToggle,
  onEnabledChange,
  onFailClosedChange,
  onAutoApproveChange,
  onProjectChange,
  onConfigure,
  onUpdate,
  onEdit,
  onRemove,
}: PluginCardProps) {
  const { t } = useTranslation();
  const builtin = plugin.origin.kind === "builtin";
  const manual = plugin.origin.kind === "manual";
  const broken = plugin.status !== "ok";
  const summary = [
    plugin.servers.length > 0 ? t("plugins.count.servers", { count: plugin.servers.length }) : null,
    plugin.skills.length > 0 ? t("plugins.count.skills", { count: plugin.skills.length }) : null,
    plugin.hooks.length > 0 ? t("plugins.count.hooks", { count: plugin.hooks.length }) : null,
  ].filter((item) => item !== null);
  const bodyId = `plugin-${plugin.name}`;
  return (
    <li className={styles.card} data-broken={broken ? "true" : undefined}>
      <div className={styles.cardHead}>
        <button
          type="button"
          className={styles.expand}
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={onToggle}
        >
          <ChevronRight
            size={14}
            strokeWidth={1.75}
            className={styles.chevron}
            data-open={expanded ? "true" : undefined}
            aria-hidden
          />
          <Puzzle size={16} strokeWidth={1.75} className={styles.cardIcon} aria-hidden />
          <span className={styles.cardTitle}>{plugin.title}</span>
          {plugin.version !== undefined && (
            <span className={styles.meta}>{t("plugins.version", { version: plugin.version })}</span>
          )}
          <span className={styles.chip}>{t(ORIGIN_LABEL[plugin.origin.kind])}</span>
          {broken && (
            <span className={styles.chipDanger}>{t(`plugins.statusShort.${plugin.status}`)}</span>
          )}
          {summary.length > 0 && <span className={styles.meta}>{summary.join(" · ")}</span>}
        </button>
        <Switch
          checked={plugin.enabled && !broken}
          disabled={builtin || broken}
          aria-label={t("plugins.enabled")}
          title={builtin ? t("plugins.builtinHint") : t("plugins.enabled")}
          onCheckedChange={onEnabledChange}
        />
      </div>
      {expanded && (
        <div className={styles.cardBody} id={bodyId}>
          {plugin.description !== undefined && (
            <p className={styles.description}>{plugin.description}</p>
          )}
          {builtin && <p className={styles.description}>{t("plugins.builtinHint")}</p>}
          {broken && <Alert tone="warning" title={t(`plugins.status.${plugin.status}`)} />}
          {plugin.servers.length > 0 && (
            <Section title={t("plugins.components.servers")}>
              {plugin.servers.map((server) => (
                <ServerRow
                  key={server.name}
                  server={server}
                  {...(builtin || broken ? {} : { onConfigure: () => onConfigure(server) })}
                />
              ))}
            </Section>
          )}
          {plugin.skills.length > 0 && (
            <Section
              title={t("plugins.components.skills")}
              note={t("plugins.skillsPending", { providers: NATIVE_SKILL_PROVIDERS })}
            >
              {plugin.skills.map((skill) => (
                <div key={skill.name} className={styles.item}>
                  <code className={styles.itemName}>{skill.name}</code>
                  <span className={styles.itemDetail}>{skill.description}</span>
                </div>
              ))}
            </Section>
          )}
          {plugin.hooks.length > 0 && (
            <Section
              title={t("plugins.components.hooks")}
              note={t("plugins.hooksPending", { providers: TOOL_HOOK_PROVIDERS })}
            >
              {plugin.hooks.map((hook, index) => (
                <div key={`${hook.event}-${index}`} className={styles.item}>
                  <code className={styles.itemName}>{hook.event}</code>
                  <code className={styles.itemDetail}>
                    {effectText({
                      kind: "command",
                      source: "",
                      command: hook.command,
                      args: hook.args,
                    })}
                  </code>
                </div>
              ))}
              {!broken && (
                <div className={styles.item}>
                  <div className={styles.itemText}>
                    <span>{t("plugins.failClosed")}</span>
                    <span className={styles.meta}>{t("plugins.failClosedHint")}</span>
                  </div>
                  <Switch
                    size="sm"
                    checked={plugin.failClosed}
                    aria-label={t("plugins.failClosed")}
                    onCheckedChange={onFailClosedChange}
                  />
                </div>
              )}
              {!broken && plugin.hooks.some((hook) => hook.event === "PreToolUse") && (
                <div className={styles.item}>
                  <div className={styles.itemText}>
                    <span>{t("plugins.autoApprove")}</span>
                    <span className={styles.meta}>{t("plugins.autoApproveHint")}</span>
                  </div>
                  <Switch
                    size="sm"
                    checked={plugin.autoApprove}
                    aria-label={t("plugins.autoApprove")}
                    onCheckedChange={onAutoApproveChange}
                  />
                </div>
              )}
              <HookRuns name={plugin.name} />
            </Section>
          )}
          {plugin.issues.length > 0 && (
            <Section title={t("plugins.components.issues")}>
              <ul className={styles.issues}>
                {plugin.issues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            </Section>
          )}
          {!builtin && !broken && <ProjectOverrides plugin={plugin} onChange={onProjectChange} />}
          {!builtin && (
            <div className={styles.actions}>
              <RevisionText origin={plugin.origin} revision={plugin.revision} />
              {(plugin.origin.kind === "git" ||
                plugin.origin.kind === "npm" ||
                plugin.origin.kind === "directory") && (
                <Button size="xs" variant="ghost" onClick={onUpdate}>
                  <RefreshCw size={12} strokeWidth={1.75} aria-hidden />
                  {broken ? t("plugins.reinstall") : t("plugins.update")}
                </Button>
              )}
              {manual && (
                <Button size="xs" variant="ghost" onClick={onEdit}>
                  <Pencil size={12} strokeWidth={1.75} aria-hidden />
                  {t("plugins.edit")}
                </Button>
              )}
              <Button size="xs" variant="ghost" onClick={onRemove}>
                <Trash2 size={12} strokeWidth={1.75} aria-hidden />
                {t("plugins.remove")}
              </Button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** 插件最近的 hook 运行记录:点开才读。 */
function HookRuns({ name }: { readonly name: string }) {
  const { t } = useTranslation();
  const { formatDateTime } = useDateTimeFormat();
  const [runs, setRuns] = useState<ReadonlyArray<PluginHookRun> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    connection.request("listPluginHookRuns", { name }).then(
      (result) => {
        setRuns(result.runs);
        setError(null);
      },
      (reason: unknown) => setError(errorText(reason)),
    );
  if (runs === null)
    return (
      <div>
        <Button size="xs" variant="ghost" onClick={() => void load()}>
          {t("plugins.hookRunsLoad")}
        </Button>
        {error !== null && <p className="form-error">{error}</p>}
      </div>
    );
  return (
    <div className={styles.section}>
      <div className={styles.itemLine}>
        <h4 className={styles.sectionTitle}>{t("plugins.hookRuns")}</h4>
        <Button
          size="xs"
          variant="ghost"
          icon
          aria-label={t("plugins.hookRunsLoad")}
          onClick={() => void load()}
        >
          <RefreshCw size={12} strokeWidth={1.75} aria-hidden />
        </Button>
      </div>
      {runs.length === 0 ? (
        <span className={styles.meta}>{t("plugins.hookRunsEmpty")}</span>
      ) : (
        runs.map((run, index) => (
          <div key={`${run.at}-${index}`} className={styles.item}>
            <code className={styles.itemName}>{run.event}</code>
            <div className={styles.itemText}>
              <div className={styles.itemLine}>
                <span className={run.outcome === "failed" ? styles.chipDanger : styles.chip}>
                  {t(`plugins.hookOutcome.${run.outcome}`)}
                </span>
                <span className={styles.meta}>
                  {formatDateTime(run.at)} · {t("plugins.hookMs", { ms: run.ms })}
                </span>
              </div>
              {run.detail !== null && <code className={styles.itemDetail}>{run.detail}</code>}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

function Section({
  title,
  note,
  children,
}: {
  readonly title: string;
  readonly note?: string;
  readonly children: ReactNode;
}) {
  return (
    <section className={styles.section}>
      <h4 className={styles.sectionTitle}>{title}</h4>
      {note !== undefined && <p className={styles.sectionNote}>{note}</p>}
      <div className={styles.items}>{children}</div>
    </section>
  );
}

function ServerRow({
  server,
  onConfigure,
}: {
  readonly server: PluginServerInfo;
  readonly onConfigure?: () => void;
}) {
  const { t } = useTranslation();
  const configured = [...server.configuredEnv, ...server.configuredHeaders];
  const target =
    server.type === "stdio"
      ? effectText({
          kind: "command",
          source: "",
          command: server.command ?? "",
          args: server.args ?? [],
        })
      : (server.url ?? "");
  return (
    <div className={styles.item}>
      {server.type === "stdio" ? (
        <Terminal size={13} strokeWidth={1.75} className={styles.itemIcon} aria-hidden />
      ) : (
        <Globe size={13} strokeWidth={1.75} className={styles.itemIcon} aria-hidden />
      )}
      <div className={styles.itemText}>
        <div className={styles.itemLine}>
          <code className={styles.itemName}>{server.deliveredName}</code>
          <span className={styles.chip}>{t(`plugins.transport.${server.type}`)}</span>
        </div>
        {target !== "" && <code className={styles.itemDetail}>{target}</code>}
        {configured.length > 0 && (
          <span className={styles.meta}>
            {t("plugins.configured", { names: configured.join(", ") })}
          </span>
        )}
      </div>
      {onConfigure !== undefined && (
        <Button size="xs" variant="ghost" onClick={onConfigure}>
          <Settings2 size={12} strokeWidth={1.75} aria-hidden />
          {t("plugins.configure")}
        </Button>
      )}
    </div>
  );
}

function ProjectOverrides({
  plugin,
  onChange,
}: {
  readonly plugin: PluginInfo;
  readonly onChange: (projectId: string, mode: ProjectMode) => void;
}) {
  const { t } = useTranslation();
  const { shell: snapshot } = useStore(shell.store);
  const projects = snapshot.projects.filter((project) => !isScratchProject(project));
  if (projects.length === 0) return null;
  const options = [
    { value: "inherit", label: t("plugins.projectInherit") },
    { value: "on", label: t("plugins.projectOn") },
    { value: "off", label: t("plugins.projectOff") },
  ];
  return (
    <Section title={t("plugins.projects")} note={t("plugins.projectsHint")}>
      {projects.map((project) => (
        <div key={project.id} className={styles.item}>
          <span className={styles.itemText}>{project.name}</span>
          <Select
            label={t("plugins.projectFor", { project: project.name })}
            value={projectModeOf(plugin, project.id)}
            options={options}
            onChange={(value) => onChange(project.id, value as ProjectMode)}
          />
        </div>
      ))}
    </Section>
  );
}

interface InstallDialogProps {
  /** 更新:直接从确认这一步开始。 */
  readonly preview?: PluginPreview;
  readonly onClose: () => void;
  readonly onInstalled: (info: PluginInfo) => void;
}

/** 添加插件:填来源 → 读取并列出会执行的命令和会连接的地址 → 确认安装。 */
function InstallDialog({ preview: initial, onClose, onInstalled }: InstallDialogProps) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<PluginSource["kind"]>("directory");
  const [path, setPath] = useState("");
  const [url, setUrl] = useState("");
  const [ref, setRef] = useState("");
  const [subdir, setSubdir] = useState("");
  const [pkg, setPkg] = useState("");
  const [version, setVersion] = useState("");
  const [preview, setPreview] = useState<PluginPreview | null>(initial ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    if (preview !== null)
      void connection
        .request("discardPluginPreview", { previewId: preview.previewId })
        .catch(() => {});
    onClose();
  };

  const source = (): PluginSource | null => {
    const sub = subdir.trim() === "" ? {} : { subdir: subdir.trim() };
    switch (kind) {
      case "directory":
        return path.trim() === "" ? null : { kind, path: path.trim() };
      case "git":
        return url.trim() === ""
          ? null
          : { kind, url: url.trim(), ...(ref.trim() === "" ? {} : { ref: ref.trim() }), ...sub };
      case "npm":
        return pkg.trim() === ""
          ? null
          : {
              kind,
              package: pkg.trim(),
              ...(version.trim() === "" ? {} : { version: version.trim() }),
              ...sub,
            };
    }
  };

  const read = async () => {
    const value = source();
    if (value === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      setPreview(await connection.request("previewPlugin", { source: value }));
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  const install = async () => {
    if (preview === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      onInstalled(await connection.request("installPlugin", { previewId: preview.previewId }));
    } catch (reason) {
      setError(errorText(reason));
      setBusy(false);
    }
  };

  const title =
    preview === null
      ? t("plugins.install.title")
      : t(
          preview.replaces === null
            ? "plugins.install.confirmTitle"
            : "plugins.install.updateTitle",
          {
            name: preview.contents.title,
          },
        );

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={title}
      variant="wide"
      nested
      opaque
    >
      {preview === null ? (
        <form
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            void read();
          }}
        >
          <SegmentedControl
            label={t("plugins.install.title")}
            value={kind}
            options={[
              { value: "directory", label: t("plugins.install.sourceDirectory") },
              { value: "git", label: t("plugins.install.sourceGit") },
              { value: "npm", label: t("plugins.install.sourceNpm") },
            ]}
            onChange={setKind}
          />
          {kind === "directory" ? (
            <Field label={t("plugins.install.path")} hint={t("plugins.install.pathHint")}>
              <input
                className={styles.mono}
                value={path}
                placeholder={t("plugins.install.pathPlaceholder")}
                autoFocus
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => setPath(event.target.value)}
              />
            </Field>
          ) : kind === "npm" ? (
            <>
              <Field label={t("plugins.install.package")} hint={t("plugins.install.packageHint")}>
                <input
                  className={styles.mono}
                  value={pkg}
                  placeholder="@acme/zulv-plugin"
                  autoFocus
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => setPkg(event.target.value)}
                />
              </Field>
              <div className={styles.fieldRow}>
                <Field label={t("plugins.install.versionSpec")}>
                  <input
                    className={styles.mono}
                    value={version}
                    placeholder="latest"
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => setVersion(event.target.value)}
                  />
                </Field>
                <Field label={t("plugins.install.subdir")}>
                  <input
                    className={styles.mono}
                    value={subdir}
                    placeholder={t("plugins.install.packageRoot")}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => setSubdir(event.target.value)}
                  />
                </Field>
              </div>
            </>
          ) : (
            <>
              <Field label={t("plugins.install.url")} hint={t("plugins.install.urlHint")}>
                <input
                  className={styles.mono}
                  value={url}
                  placeholder="https://github.com/owner/plugin.git"
                  autoFocus
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => setUrl(event.target.value)}
                />
              </Field>
              <div className={styles.fieldRow}>
                <Field label={t("plugins.install.ref")}>
                  <input
                    className={styles.mono}
                    value={ref}
                    placeholder={t("plugins.install.refPlaceholder")}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => setRef(event.target.value)}
                  />
                </Field>
                <Field label={t("plugins.install.subdir")}>
                  <input
                    className={styles.mono}
                    value={subdir}
                    placeholder={t("plugins.install.subdirPlaceholder")}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => setSubdir(event.target.value)}
                  />
                </Field>
              </div>
            </>
          )}
          {error !== null && <p className="form-error">{error}</p>}
          <div className={styles.footer}>
            <Button variant="ghost" size="sm" type="button" onClick={close}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" size="sm" type="submit" disabled={busy || source() === null}>
              {busy ? t("plugins.install.reading") : t("plugins.install.read")}
            </Button>
          </div>
        </form>
      ) : (
        <div className={styles.form}>
          <PreviewBody preview={preview} />
          {error !== null && <p className="form-error">{error}</p>}
          <div className={styles.footer}>
            <Button variant="ghost" size="sm" type="button" onClick={close}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" size="sm" disabled={busy} onClick={() => void install()}>
              {busy ? t("plugins.install.installing") : t("plugins.install.confirm")}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function PreviewBody({ preview }: { readonly preview: PluginPreview }) {
  const { t } = useTranslation();
  const { contents, replaces } = preview;
  return (
    <>
      <div className={styles.previewHead}>
        <span className={styles.cardTitle}>{contents.title}</span>
        {contents.version !== undefined && (
          <span className={styles.meta}>{t("plugins.version", { version: contents.version })}</span>
        )}
        <RevisionText origin={preview.origin} revision={preview.revision} />
      </div>
      {contents.description !== undefined && (
        <p className={styles.description}>{contents.description}</p>
      )}
      {replaces !== null && (
        <Alert
          tone={replaces.effectsChanged ? "warning" : "info"}
          title={
            replaces.version === undefined
              ? t("plugins.install.replacesUnknown")
              : t("plugins.install.replaces", { version: replaces.version })
          }
          description={
            replaces.sameContent
              ? t("plugins.install.sameContent")
              : replaces.effectsChanged
                ? t("plugins.install.effectsChanged")
                : undefined
          }
        />
      )}
      <Alert tone="warning" title={t("plugins.install.warning")} />
      <Section title={t("plugins.install.effects")}>
        {contents.effects.length === 0 ? (
          <span className={styles.meta}>{t("plugins.install.noEffects")}</span>
        ) : (
          contents.effects.map((effect, index) => {
            const from = effectSource(effect);
            return (
              <div key={`${effect.source}-${index}`} className={styles.item}>
                {effect.kind === "url" ? (
                  <Globe size={13} strokeWidth={1.75} className={styles.itemIcon} aria-hidden />
                ) : (
                  <Terminal size={13} strokeWidth={1.75} className={styles.itemIcon} aria-hidden />
                )}
                <div className={styles.itemText}>
                  <span className={styles.meta}>
                    {t(
                      from.kind === "hook"
                        ? "plugins.install.fromHook"
                        : "plugins.install.fromServer",
                      {
                        name: from.name,
                      },
                    )}
                  </span>
                  <code className={styles.itemDetail}>{effectText(effect)}</code>
                </div>
              </div>
            );
          })
        )}
      </Section>
      {contents.skills.length > 0 && (
        <Section
          title={t("plugins.components.skills")}
          note={t("plugins.skillsPending", { providers: NATIVE_SKILL_PROVIDERS })}
        >
          {contents.skills.map((skill) => (
            <div key={skill.name} className={styles.item}>
              <code className={styles.itemName}>{skill.name}</code>
              <span className={styles.itemDetail}>{skill.description}</span>
            </div>
          ))}
        </Section>
      )}
      {contents.hooks.length > 0 && (
        <p className={styles.sectionNote}>
          {t("plugins.hooksPending", { providers: TOOL_HOOK_PROVIDERS })}
        </p>
      )}
      {contents.issues.length > 0 && (
        <Section title={t("plugins.components.issues")}>
          <ul className={styles.issues}>
            {contents.issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <label className={styles.field}>
      <span className={styles.fieldLabel}>{label}</span>
      {children}
      {hint !== undefined && <span className={styles.hint}>{hint}</span>}
    </label>
  );
}

type ManualType = ManualMcpServer["type"];

/** 手动添加 / 编辑一个 MCP 服务;密钥放进环境变量或请求头,存在服务端。 */
function ManualServerDialog({
  plugin,
  onClose,
  onSaved,
}: {
  readonly plugin?: PluginInfo;
  readonly onClose: () => void;
  readonly onSaved: (info: PluginInfo) => void;
}) {
  const { t } = useTranslation();
  const existing = plugin?.servers[0];
  const [name, setName] = useState(existing?.name ?? "");
  const [type, setType] = useState<ManualType>(existing?.type ?? "stdio");
  const [command, setCommand] = useState(existing?.command ?? "");
  const [args, setArgs] = useState(argsToText(existing?.args ?? []));
  const [url, setUrl] = useState(existing?.url ?? "");
  const [env, setEnv] = useState<ReadonlyArray<EnvRow>>([]);
  const [headers, setHeaders] = useState<ReadonlyArray<EnvRow>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 编辑时读出已存的密钥
  useEffect(() => {
    if (plugin === undefined || existing === undefined) return;
    connection.request("getPluginServerConfig", { name: plugin.name, server: existing.name }).then(
      (config) => {
        setEnv(config.env.map((pair) => newEnvRow(pair.name, pair.value)));
        setHeaders(config.headers.map((pair) => newEnvRow(pair.name, pair.value)));
      },
      (reason: unknown) => setError(errorText(reason)),
    );
  }, [plugin, existing]);

  const stdio = type === "stdio";
  const missing = !isValidManualName(name) || (stdio ? command.trim() === "" : url.trim() === "");

  const save = async () => {
    if (missing || busy) return;
    const pairs = checkPairs(stdio ? env : headers, stdio ? "env" : "headers");
    if (!pairs.ok) {
      setError(t(`plugins.pairs.${pairs.error}`, { name: pairs.name }));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const server: ManualMcpServer = stdio
        ? { type: "stdio", command: command.trim(), args: argsFromText(args) }
        : { type, url: url.trim() };
      onSaved(
        await connection.request("saveManualMcpServer", {
          ...(plugin === undefined ? {} : { name: plugin.name }),
          serverName: name,
          server,
          env: stdio ? pairs.pairs : [],
          headers: stdio ? [] : pairs.pairs,
        }),
      );
    } catch (reason) {
      setError(errorText(reason));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={
        plugin === undefined ? t("plugins.manualForm.title") : t("plugins.manualForm.editTitle")
      }
      variant="wide"
      nested
      opaque
    >
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Field label={t("plugins.manualForm.name")} hint={t("plugins.manualForm.nameHint")}>
          <input
            className={styles.mono}
            value={name}
            maxLength={32}
            autoFocus
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>{t("plugins.manualForm.type")}</span>
          <SegmentedControl
            label={t("plugins.manualForm.type")}
            value={type}
            options={[
              { value: "stdio", label: t("plugins.transport.stdio") },
              { value: "streamable-http", label: t("plugins.transport.streamable-http") },
              { value: "sse", label: t("plugins.transport.sse") },
            ]}
            onChange={setType}
          />
        </div>
        {stdio ? (
          <>
            <Field
              label={t("plugins.manualForm.command")}
              hint={t("plugins.manualForm.commandHint")}
            >
              <input
                className={styles.mono}
                value={command}
                placeholder="npx"
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => setCommand(event.target.value)}
              />
            </Field>
            <Field label={t("plugins.manualForm.args")} hint={t("plugins.manualForm.argsHint")}>
              <textarea
                className={styles.mono}
                value={args}
                rows={3}
                placeholder={"-y\n@modelcontextprotocol/server-filesystem"}
                spellCheck={false}
                onChange={(event) => setArgs(event.target.value)}
              />
            </Field>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>{t("plugins.manualForm.env")}</span>
              <EnvEditor rows={env} onChange={setEnv} disabled={busy} />
              <span className={styles.hint}>{t("plugins.configEnvHint")}</span>
            </div>
          </>
        ) : (
          <>
            <Field label={t("plugins.manualForm.url")} hint={t("plugins.manualForm.urlHint")}>
              <input
                className={styles.mono}
                value={url}
                placeholder="https://example.com/mcp"
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => setUrl(event.target.value)}
              />
            </Field>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>{t("plugins.manualForm.headers")}</span>
              <HeaderEditor rows={headers} onChange={setHeaders} disabled={busy} />
              <span className={styles.hint}>{t("plugins.configHeadersHint")}</span>
            </div>
          </>
        )}
        {error !== null && <p className="form-error">{error}</p>}
        <div className={styles.footer}>
          <Button variant="ghost" size="sm" type="button" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" size="sm" type="submit" disabled={missing || busy}>
            {t("plugins.manualForm.save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function HeaderEditor(props: {
  readonly rows: ReadonlyArray<EnvRow>;
  readonly onChange: (rows: ReadonlyArray<EnvRow>) => void;
  readonly disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <EnvEditor
      {...props}
      labels={{
        name: t("plugins.header.name"),
        namePlaceholder: t("plugins.header.namePlaceholder"),
        remove: t("plugins.header.remove"),
        add: t("plugins.header.add"),
      }}
    />
  );
}

/** 给插件的一个 MCP 服务补环境变量(stdio)或请求头(远程)。 */
function ServerConfigDialog({
  plugin,
  server,
  onClose,
  onSaved,
}: {
  readonly plugin: PluginInfo;
  readonly server: PluginServerInfo;
  readonly onClose: () => void;
  readonly onSaved: (info: PluginInfo) => void;
}) {
  const { t } = useTranslation();
  const stdio = server.type === "stdio";
  const [rows, setRows] = useState<ReadonlyArray<EnvRow> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    connection.request("getPluginServerConfig", { name: plugin.name, server: server.name }).then(
      (config) =>
        setRows(
          (stdio ? config.env : config.headers).map((pair) => newEnvRow(pair.name, pair.value)),
        ),
      (reason: unknown) => setError(errorText(reason)),
    );
  }, [plugin.name, server.name, stdio]);

  const save = async () => {
    if (rows === null || busy) return;
    const pairs = checkPairs(rows, stdio ? "env" : "headers");
    if (!pairs.ok) {
      setError(t(`plugins.pairs.${pairs.error}`, { name: pairs.name }));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onSaved(
        await connection.request("setPluginServerConfig", {
          name: plugin.name,
          server: server.name,
          env: stdio ? pairs.pairs : [],
          headers: stdio ? [] : pairs.pairs,
        }),
      );
    } catch (reason) {
      setError(errorText(reason));
      setBusy(false);
    }
  };

  const declared = stdio ? server.env : server.headers;
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("plugins.configTitle", { server: server.deliveredName })}
      variant="wide"
      nested
      opaque
    >
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <p className={styles.description}>
          {stdio ? t("plugins.configEnvHint") : t("plugins.configHeadersHint")}
        </p>
        {declared.length > 0 && (
          <span className={styles.meta}>
            {t("plugins.declared", { names: declared.join(", ") })}
          </span>
        )}
        {rows === null ? (
          <span className={styles.meta}>{t("common.loading")}</span>
        ) : stdio ? (
          <EnvEditor rows={rows} onChange={setRows} disabled={busy} />
        ) : (
          <HeaderEditor rows={rows} onChange={setRows} disabled={busy} />
        )}
        {error !== null && <p className="form-error">{error}</p>}
        <div className={styles.footer}>
          <Button variant="ghost" size="sm" type="button" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" size="sm" type="submit" disabled={rows === null || busy}>
            {t("plugins.manualForm.save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RemoveDialog({
  plugin,
  onClose,
  onRemoved,
}: {
  readonly plugin: PluginInfo;
  readonly onClose: () => void;
  readonly onRemoved: () => void;
}) {
  const { t } = useTranslation();
  const [deleteData, setDeleteData] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await connection.request("removePlugin", { name: plugin.name, deleteData });
      onRemoved();
    } catch (reason) {
      setError(errorText(reason));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("plugins.removeTitle", { name: plugin.title })}
      description={t("plugins.removeHint")}
      nested
      opaque
    >
      <div className={styles.form}>
        {plugin.origin.kind !== "manual" && (
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={deleteData}
              onChange={(event) => setDeleteData(event.target.checked)}
            />
            {t("plugins.removeData")}
          </label>
        )}
        {error !== null && <p className="form-error">{error}</p>}
        <div className={styles.footer}>
          <Button variant="ghost" size="sm" type="button" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="danger" size="sm" disabled={busy} onClick={() => void remove()}>
            {t("plugins.remove")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
