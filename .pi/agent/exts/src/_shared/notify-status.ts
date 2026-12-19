import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { execSync } from "node:child_process";

export function notifyStatus(status: "waiting" | "finish", mode: ExtensionContext["mode"]): void {
  if (!process.env.WEZTERM_PANE) {
    if (mode === "tui" && process.stdout.isTTY) {
      const value = Buffer.from(status).toString("base64");
      process.stdout.write(`\x1b]1337;SetUserVar=PI_MSB_STATUS=${value}\x07`);
    }
    return;
  }

  try {
    execSync(`wezterm cli set-tab-title status:${status}`, { stdio: "ignore" });
  } catch (e) {
    console.warn("[Notify Status] Failed to set wezterm title!", e);
  }
}
