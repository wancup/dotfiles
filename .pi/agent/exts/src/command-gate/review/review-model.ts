import { hasApi, type OpenAICodexResponsesOptions, type Tool } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export const SAFETY_MODEL_PROVIDER = "openai-codex";
export const SAFETY_MODEL_ID = "gpt-6-luna";
export const SAFETY_MODEL_API = "openai-codex-responses";

export type SafetyReviewContext = Pick<ExtensionContext, "cwd" | "signal"> & {
  modelRegistry: Pick<ExtensionContext["modelRegistry"], "find" | "complete">;
};

export function createReviewRequest(ctx: SafetyReviewContext, input: string, systemPrompt?: string) {
  const { modelRegistry, signal } = ctx;
  const model = modelRegistry.find(SAFETY_MODEL_PROVIDER, SAFETY_MODEL_ID);
  if (!model) {
    throw new Error(`安全性判定モデル ${SAFETY_MODEL_PROVIDER}/${SAFETY_MODEL_ID} が見つかりませんでした。`);
  }
  if (!hasApi(model, SAFETY_MODEL_API)) {
    throw new Error(`安全性判定モデルのAPIが${SAFETY_MODEL_API}ではありませんでした: ${model.api}`);
  }

  return async (tool: Tool, options: OpenAICodexResponsesOptions): Promise<unknown> => {
    signal?.throwIfAborted();
    const response = await modelRegistry.complete(
      model,
      {
        ...(systemPrompt ? { systemPrompt } : {}),
        tools: [tool],
        messages: [{ role: "user", content: [{ type: "text", text: input }], timestamp: Date.now() }],
      },
      { ...options, toolChoice: "required", ...(signal ? { signal } : {}) },
    );
    signal?.throwIfAborted();

    if (response.stopReason === "error") throw new Error(response.errorMessage ?? "原因不明");
    const calls = response.content.filter((item) => item.type === "toolCall");
    const [call] = calls;
    if (
      response.stopReason !== "toolUse" || calls.length !== 1 || call?.name !== tool.name
      || call.namespace !== undefined || call.argumentsError !== undefined
    ) {
      throw new Error("安全性判定モデルから有効な判定を1件取得できませんでした。");
    }
    return call.arguments;
  };
}
