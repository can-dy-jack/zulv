import type { AuthSessionInfo, Scope } from "@zulv/contracts";
import { useCallback, useEffect, useState } from "react";
import { useServerInfo } from "../hooks.ts";
import { useTranslation } from "../i18n/index.ts";
import { formatDateTime, formatTime } from "../i18n/format.ts";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../runtime.ts";
import { Select } from "../ui/Select.tsx";
import { SettingsRow, SettingsSection } from "./primitives.tsx";
import styles from "./SettingsDialog.module.css";

const PRESETS: ReadonlyArray<{ id: "read" | "write" | "full"; scopes: ReadonlyArray<Scope> }> = [
  { id: "read", scopes: ["read"] },
  { id: "write", scopes: ["read", "write"] },
  { id: "full", scopes: ["read", "write", "terminal"] },
];

/** 设备与配对(只有 admin 看得到):生成一次性配对链接,查看并撤销已配对的设备。 */
export function DevicesPage() {
  const { t } = useTranslation();
  const info = useServerInfo();
  const [sessions, setSessions] = useState<ReadonlyArray<AuthSessionInfo>>([]);
  const [label, setLabel] = useState("");
  const [preset, setPreset] = useState(0);
  const [base, setBase] = useState("");
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    connection
      .request("listAuthSessions")
      .then(setSessions, (reason: unknown) => setError(errorText(reason)));
  }, []);

  useEffect(refresh, [refresh]);
  useEffect(() => {
    setBase((current) => (current === "" ? (info?.publicUrl ?? location.origin) : current));
  }, [info?.publicUrl]);

  if (info === null || !info.scopes.includes("admin")) return null;

  async function create() {
    setError(null);
    try {
      const pairing = await connection.request("createPairing", {
        label: label.trim() || t("devices.defaultName"),
        scopes: PRESETS[preset]!.scopes,
      });
      setLink({
        url: `${base.replace(/\/+$/, "")}/#pair=${pairing.code}`,
        expiresAt: pairing.expiresAt,
      });
      setLabel("");
    } catch (reason) {
      setError(errorText(reason));
    }
  }

  async function revoke(session: AuthSessionInfo) {
    setError(null);
    try {
      await connection.request("revokeAuthSession", { sessionId: session.id });
      refresh();
    } catch (reason) {
      setError(errorText(reason));
    }
  }

  return (
    <>
      <SettingsSection title={t("devices.pairSection")}>
        <SettingsRow title={t("devices.name")} description={t("devices.nameDescription")}>
          <input
            placeholder={t("devices.namePlaceholder")}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </SettingsRow>
        <SettingsRow
          title={t("devices.scopes")}
          description={t(`devices.presets.${PRESETS[preset]!.id}.hint`)}
          control={
            <Select
              label={t("devices.scopes")}
              value={String(preset)}
              options={PRESETS.map((p, index) => ({
                value: String(index),
                label: t(`devices.presets.${p.id}.label`),
              }))}
              onChange={(value) => setPreset(Number(value))}
            />
          }
        />
        <SettingsRow title={t("devices.address")} description={t("devices.addressDescription")}>
          <input value={base} onChange={(e) => setBase(e.target.value)} />
        </SettingsRow>
        <SettingsRow
          title={t("devices.link")}
          description={t("devices.linkDescription")}
          control={
            <button type="button" className="primary" onClick={() => void create()}>
              {t("devices.generate")}
            </button>
          }
        >
          {link !== null && (
            <>
              <code className={styles.code}>{link.url}</code>
              <div className={styles.inline}>
                <span className={styles.hint}>
                  {t("devices.validUntil", { time: formatTime(link.expiresAt) })}
                </span>
                <button type="button" onClick={() => void navigator.clipboard?.writeText(link.url)}>
                  {t("common.copy")}
                </button>
              </div>
            </>
          )}
          {error !== null && <div className="form-error">{error}</div>}
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t("devices.pairedSection")}>
        {sessions.map((session) => (
          <SettingsRow
            key={session.id}
            title={`${session.label}${session.current ? t("devices.current") : ""}`}
            description={`${session.scopes.join("+")}${
              session.lastSeenAt !== null ? ` · ${formatDateTime(session.lastSeenAt)}` : ""
            }`}
            control={
              <button type="button" onClick={() => void revoke(session)}>
                {t("common.revoke")}
              </button>
            }
          />
        ))}
        {sessions.length === 0 && (
          <SettingsRow title={t("devices.none")} description={t("devices.noneDescription")} />
        )}
      </SettingsSection>
    </>
  );
}
