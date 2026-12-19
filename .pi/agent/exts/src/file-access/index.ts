import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { resolve } from "node:path";
import { expandPath, extractPathsFromCommand, isForbiddenFile, normalizePath } from "./path-utils.ts";

function checkPath(filePath: string, ctx: ExtensionContext): { block: true; reason: string } | void {
  const resolved = resolve(ctx.cwd, expandPath(filePath));
  if (!isForbiddenFile(resolved)) return;

  if (ctx.hasUI) ctx.ui.notify(`Cannot Access!: ${filePath}`, "error");
  return { block: true, reason: `"${filePath}" はセンシティブなファイルのためアクセスが禁止されています` };
}

export default function(pi: ExtensionAPI) {
  pi.on("tool_call", async (event, ctx) => {
    if (["read", "write", "edit", "grep", "find", "ls"].includes(event.toolName)) {
      const input = event.input as Record<string, unknown>;
      const rawPath = (input.path ?? input.directory) as string | undefined;
      if (!rawPath) return;
      return checkPath(normalizePath(rawPath), ctx);
    }

    if (isToolCallEventType("bash", event)) {
      const command = event.input.command;
      if (!command) return;

      const paths = extractPathsFromCommand(command);
      for (const p of paths) {
        const result = checkPath(p, ctx);
        if (result) return result;
      }
    }

    return;
  });
}
