import type { AuthSessionInfo, Scope } from "@zulv/contracts";
import { useCallback, useEffect, useState } from "react";
import { useServerInfo } from "./hooks.ts";
import { connection } from "./runtime.ts";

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
export function AccessPanel() {
  const info = useServerInfo();
  const [open, setOpen] = useState(false);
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

  useEffect(() => {
    if (open) refresh();
  }, [open, refresh]);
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
    <section className="access-panel">
      <button type="button" onClick={() => setOpen((value) => !value)}>
        {open ? "收起设备与配对" : "设备与配对"}
      </button>
      {open && (
        <div className="access-body">
          <div className="access-row">
            <input
              placeholder="设备名称"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
            <select value={preset} onChange={(e) => setPreset(Number(e.target.value))}>
              {PRESETS.map((p, index) => (
                <option key={p.label} value={index}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <div className="access-hint">{PRESETS[preset]!.hint}</div>
          <input
            className="access-base"
            title="对方打开页面用的地址"
            value={base}
            onChange={(e) => setBase(e.target.value)}
          />
          <button type="button" onClick={() => void create()}>
            生成配对链接
          </button>
          {link !== null && (
            <div className="access-link">
              <code>{link.url}</code>
              <div className="access-hint">
                只能用一次,{new Date(link.expiresAt).toLocaleTimeString()} 前有效。
                <button type="button" onClick={() => void navigator.clipboard?.writeText(link.url)}>
                  复制
                </button>
              </div>
            </div>
          )}
          {error !== null && <div className="form-error">{error}</div>}
          <ul className="access-sessions">
            {sessions.map((session) => (
              <li key={session.id}>
                <span>
                  {session.label}
                  {session.current && "(当前)"}
                </span>
                <span className="access-hint">
                  {session.scopes.join("+")}
                  {session.lastSeenAt !== null &&
                    ` · ${new Date(session.lastSeenAt).toLocaleString()}`}
                </span>
                <button type="button" onClick={() => void revoke(session)}>
                  撤销
                </button>
              </li>
            ))}
            {sessions.length === 0 && <li className="access-hint">还没有配对过的设备</li>}
          </ul>
        </div>
      )}
    </section>
  );
}
