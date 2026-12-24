import { type ExtensionAPI, type ExtensionContext, isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { notifyStatus } from "../_shared/notify-status.ts";
import { evaluateCommand } from "./core/deny.ts";
import { reviewHostCommand } from "./review/host-reviewer.ts";
import { reviewMicrosandboxCommand } from "./review/msb-reviewer.ts";
import {
  buildPermissionPrompt,
  classificationLabel,
  formatSafetyReviewDetails,
  type PermissionReview,
  resolveTerminalColumns,
} from "./ui/permission-prompt.ts";

const ALLOW_ONCE = "一回だけ許可";
const ALLOW_SESSION = "セッション中は常に許可";
const DENY = "拒否";
const CANCELLED = { block: true, reason: "コマンドの実行がキャンセルされました。" } as const;

async function askPermission(
  command: string,
  ctx: ExtensionContext,
  review: PermissionReview,
  sessionAllowedCommands?: Set<string>,
) {
  if (!ctx.hasUI) {
    return {
      block: true,
      reason: `AI判定が「${classificationLabel(review.classification)}」のため、UIで確認できず実行を拒否しました。\n\n${
        formatSafetyReviewDetails(review)
      }`,
    };
  }

  const columns = resolveTerminalColumns(ctx.mode, process.stdout.columns);
  const prompt = buildPermissionPrompt(command, review, columns);
  const choices = sessionAllowedCommands ? [ALLOW_ONCE, ALLOW_SESSION, DENY] : [ALLOW_ONCE, DENY];
  notifyStatus("waiting", ctx.mode);
  const choice = await ctx.ui.select(prompt, choices, ctx.signal ? { signal: ctx.signal } : undefined);
  if (ctx.signal?.aborted) return CANCELLED;
  if (choice === ALLOW_ONCE) return;
  if (choice === ALLOW_SESSION && sessionAllowedCommands) {
    sessionAllowedCommands.add(command);
    return;
  }
  return { block: true, reason: `ユーザーによって実行が拒否されました。\n\n${formatSafetyReviewDetails(review)}` };
}

export default function(pi: ExtensionAPI) {
  const sessionAllowedCommands = new Set<string>();
  const isMicrosandbox = process.env.PI_EXECUTION_ENV === "microsandbox";

  pi.on("session_start", async () => {
    sessionAllowedCommands.clear();
  });

  pi.on("tool_call", async (event, ctx) => {
    if (!isToolCallEventType("bash", event)) return;
    if (ctx.signal?.aborted) return CANCELLED;
    const command = event.input.command;

    if (isMicrosandbox && ctx.isProjectTrusted()) {
      const review = await reviewMicrosandboxCommand(command, ctx, event.toolCallId);
      if (ctx.signal?.aborted) return CANCELLED;
      if (review.decision === "allow") return;
      if (review.decision === "deny") {
        if (ctx.hasUI) ctx.ui.notify(review.reason, "error");
        return { block: true, reason: review.reason };
      }
      return askPermission(command, ctx, {
        classification: "ask",
        commandDescription: review.commandDescription,
        classificationReason: review.reason,
      });
    }

    if (evaluateCommand(command) === "deny") {
      if (ctx.hasUI) ctx.ui.notify("Permission Denied!", "error");
      return { block: true, reason: "安全上の理由により、このコマンドの実行は禁止されています。" };
    }
    if (sessionAllowedCommands.has(command)) return;
    const review = await reviewHostCommand(command, ctx);
    if (ctx.signal?.aborted) return CANCELLED;
    if (review.classification === "safe") return;
    return askPermission(command, ctx, review, sessionAllowedCommands);
  });
}
