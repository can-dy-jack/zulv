import { describe, expect, it } from "vite-plus/test";
import { systemNotificationSettingsUrl } from "./systemSettings.ts";

const chrome =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140 Safari/537.36";

describe("systemNotificationSettingsUrl", () => {
  it("is available only in the desktop shell on macOS and Windows", () => {
    expect(systemNotificationSettingsUrl(`${chrome} Electron/45.5.0`)).toMatch(
      /^x-apple\.systempreferences:/,
    );
    expect(
      systemNotificationSettingsUrl(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140 Electron/45.5.0",
      ),
    ).toBe("ms-settings:notifications");
    expect(systemNotificationSettingsUrl(chrome)).toBeNull();
    expect(
      systemNotificationSettingsUrl("Mozilla/5.0 (X11; Linux x86_64) Chrome/140 Electron/45.5.0"),
    ).toBeNull();
  });
});
