import type { ServerSettings } from "@zulv/contracts";
import { useEffect, useState } from "react";
import { errorText } from "../i18n/messages.ts";
import { useConnectionStatus } from "../state/hooks.ts";
import { connection } from "../state/runtime.ts";

/** 服务端设置:连上后读取,断线重连后重读;没连上时不请求,也不报错。 */
export function useServerSettings() {
  const connected = useConnectionStatus() === "open";
  const [settings, setSettings] = useState<ServerSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!connected) return;
    setError(null);
    connection
      .request("getServerSettings")
      .then(setSettings, (reason: unknown) => setError(errorText(reason)));
  }, [connected]);
  const save = async (patch: Partial<ServerSettings>) => {
    setError(null);
    try {
      setSettings(await connection.request("updateServerSettings", patch));
    } catch (reason) {
      setError(errorText(reason));
    }
  };
  return { settings, error, save };
}
