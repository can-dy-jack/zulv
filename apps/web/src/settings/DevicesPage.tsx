import type { AuthSessionInfo, Scope } from "@zulv/contracts";
import { useCallback, useEffect, useState } from "react";
import { useServerInfo } from "../hooks.ts";
import { connection } from "../runtime.ts";
import { Select } from "../ui/Select.tsx";
import { SettingsRow, SettingsSection } from "./primitives.tsx";
import styles from "./SettingsDialog.module.css";

const PRESETS: ReadonlyArray<{ label: string; scopes: ReadonlyArray<Scope>; hint: string }> = [
  { label: "只读", scopes: ["read"], hint: "只能看线程和改动" },
  {
    label: "操作",
    scopes: ["read", "write"],
    hint: "能发消息、批准工具调用。注意:这意味着 agent 能在本机执行命令",
  },
  {
    label: "完整",
    scopes: ["read", "write", "terminal"],
    hint: "再加上直接使用终端(等同于一个 shell)",
  },
];

/** 设备与配对(只有 admin 看得到):生成一次性配对链接,查看并撤销已配对的设备。 */
export function DevicesPage() {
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
      .then(setSessions, (reason: unknown) =>
        setError(reason instanceof Error ? reason.message : String(reason)),
      );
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
        label: label.trim() || "设备",
        scopes: PRESETS[preset]!.scopes,
      });
      setLink({
        url: `${base.replace(/\/+$/, "")}/#pair=${pairing.code}`,
        expiresAt: pairing.expiresAt,
      });
      setLabel("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function revoke(session: AuthSessionInfo) {
    setError(null);
    try {
      await connection.request("revokeAuthSession", { sessionId: session.id });
      refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  return (
    <>
      <SettingsSection title="配对新设备">
        <SettingsRow title="设备名称" description="用来在下面的列表里认出这台设备。">
          <input
            placeholder="例如:我的手机"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </SettingsRow>
        <SettingsRow
          title="权限"
          description={PRESETS[preset]!.hint}
          control={
            <Select
              label="权限"
              value={String(preset)}
              options={PRESETS.map((p, index) => ({ value: String(index), label: p.label }))}
              onChange={(value) => setPreset(Number(value))}
            />
          }
        />
        <SettingsRow title="访问地址" description="对方打开页面用的地址。">
          <input value={base} onChange={(e) => setBase(e.target.value)} />
        </SettingsRow>
        <SettingsRow
          title="配对链接"
          description="只能用一次,过期失效。"
          control={
            <button type="button" className="primary" onClick={() => void create()}>
              生成配对链接
            </button>
          }
        >
          {link !== null && (
            <>
              <code className={styles.code}>{link.url}</code>
              <div className={styles.inline}>
                <span className={styles.hint}>
                  {new Date(link.expiresAt).toLocaleTimeString()} 前有效
                </span>
                <button type="button" onClick={() => void navigator.clipboard?.writeText(link.url)}>
                  复制
                </button>
              </div>
            </>
          )}
          {error !== null && <div className="form-error">{error}</div>}
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="已配对的设备">
        {sessions.map((session) => (
          <SettingsRow
            key={session.id}
            title={`${session.label}${session.current ? "(当前)" : ""}`}
            description={`${session.scopes.join("+")}${
              session.lastSeenAt !== null
                ? ` · ${new Date(session.lastSeenAt).toLocaleString()}`
                : ""
            }`}
            control={
              <button type="button" onClick={() => void revoke(session)}>
                撤销
              </button>
            }
          />
        ))}
        {sessions.length === 0 && (
          <SettingsRow
            title="还没有配对过的设备"
            description="生成配对链接后在另一台设备上打开即可。"
          />
        )}
      </SettingsSection>
    </>
  );
}
