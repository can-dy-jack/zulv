import type { BrowserAgentMode } from "@zulv/contracts";
import { browserPrefsController, useBrowserPrefs } from "../browser/browserPrefs.ts";
import { browserMode } from "../browser/driver.ts";
import type { LinkPreference } from "../browser/linkRouting.ts";
import { isMacPlatform } from "../commands/shortcuts.ts";
import { useTranslation } from "../i18n/index.ts";
import { useScopes } from "../state/hooks.ts";
import { Alert } from "../ui/Alert.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Switch } from "../ui/Switch.tsx";
import { SettingsRow, SettingsSection } from "./primitives.tsx";
import { useServerSettings } from "./useServerSettings.ts";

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
          description={t(`browserSettings.linkDescription.${prefs.links}`, { mod })}
          control={
            <SegmentedControl<LinkPreference>
              label={t("browserSettings.links")}
              value={prefs.links}
              options={LINKS.map((value) => ({ value, label: t(`browserSettings.link.${value}`) }))}
              onChange={(value) => browserPrefsController.setLinks(value)}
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
  const { settings, error, save } = useServerSettings();
  return (
    <>
      <SettingsSection title={t("browserSettings.agentSection")}>
        <SettingsRow
          title={t("browserSettings.agent")}
          description={
            settings === null
              ? undefined
              : t(`browserSettings.agentModeDescription.${settings.browserAgent}`)
          }
          control={
            settings !== null && (
              <SegmentedControl<BrowserAgentMode>
                label={t("browserSettings.agent")}
                value={settings.browserAgent}
                options={AGENT_MODES.map((value) => ({
                  value,
                  label: t(`browserSettings.agentMode.${value}`),
                }))}
                onChange={(value) => void save({ browserAgent: value })}
              />
            )
          }
        />
      </SettingsSection>
      {error !== null && <Alert tone="danger" title={error} />}
    </>
  );
}
