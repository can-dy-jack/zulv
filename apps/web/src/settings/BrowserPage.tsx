import type { BrowserAgentMode, ServerSettings } from "@zulv/contracts";
import { useEffect, useState } from "react";
import { browserPrefsController, useBrowserPrefs } from "../browser/browserPrefs.ts";
import { browserMode } from "../browser/driver.ts";
import type { LinkPreference } from "../browser/linkRouting.ts";
import { isMacPlatform } from "../commands/shortcuts.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { useScopes } from "../state/hooks.ts";
import { connection } from "../state/runtime.ts";
import { Alert } from "../ui/Alert.tsx";
import { Select } from "../ui/Select.tsx";
import { Switch } from "../ui/Switch.tsx";
import { SettingsRow, SettingsSection } from "./primitives.tsx";

const LINKS: ReadonlyArray<LinkPreference> = ["auto", "internal", "external"];
const AGENT_MODES: ReadonlyArray<BrowserAgentMode> = ["off", "local", "any"];

/**
 * 设置 → 浏览器:链接在哪儿打开、检测到新服务时要不要直接打开(本机偏好,人人可改);
 * agent 能不能控制浏览器、能打开哪些地址(服务端设置,只有 admin 看得到)。
 */
export function BrowserPage() {
  const { t } = useTranslation();
  const prefs = useBrowserPrefs();
  const admin = useScopes().has("admin");
  const mode = browserMode();
  const mod = isMacPlatform() ? "⌘" : "Ctrl";
  return (
    <>
      {mode === null && <Alert tone="warning" title={t("thread.panels.browserHttps")} />}
      <SettingsSection title={t("browserSettings.section")}>
        <SettingsRow
          title={t("browserSettings.links")}
          description={t("browserSettings.linksDescription", { mod })}
          control={
            <Select
              label={t("browserSettings.links")}
              value={prefs.links}
              options={LINKS.map((value) => ({ value, label: t(`browserSettings.link.${value}`) }))}
              onChange={(value) => browserPrefsController.setLinks(value as LinkPreference)}
            />
          }
        />
        <SettingsRow
          title={t("browserSettings.autoOpen")}
          description={t("browserSettings.autoOpenDescription")}
          control={
            <Switch
              checked={prefs.autoOpen}
              onCheckedChange={(checked) => browserPrefsController.setAutoOpen(checked)}
              aria-label={t("browserSettings.autoOpen")}
              title={t("browserSettings.autoOpen")}
            />
          }
        />
        <SettingsRow
          title={
            mode === "iframe" ? t("browserSettings.webVersion") : t("browserSettings.clearData")
          }
          description={
            mode === "iframe"
              ? t("browserSettings.webVersionDescription")
              : t("browserSettings.clearDataDescription")
          }
        />
      </SettingsSection>
      {admin && <AgentSection />}
    </>
  );
}

function AgentSection() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<ServerSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    connection
      .request("getServerSettings")
      .then(setSettings, (reason: unknown) => setError(errorText(reason)));
  }, []);
  const save = async (browserAgent: BrowserAgentMode) => {
    setError(null);
    try {
      setSettings(await connection.request("updateServerSettings", { browserAgent }));
    } catch (reason) {
      setError(errorText(reason));
    }
  };
  return (
    <SettingsSection title={t("browserSettings.agentSection")}>
      <SettingsRow
        title={t("browserSettings.agent")}
        description={t("browserSettings.agentDescription")}
        control={
          settings !== null && (
            <Select
              label={t("browserSettings.agent")}
              value={settings.browserAgent}
              options={AGENT_MODES.map((value) => ({
                value,
                label: t(`browserSettings.agentMode.${value}`),
              }))}
              onChange={(value) => void save(value as BrowserAgentMode)}
            />
          )
        }
      />
      {error !== null && <div className="form-error">{error}</div>}
    </SettingsSection>
  );
}
