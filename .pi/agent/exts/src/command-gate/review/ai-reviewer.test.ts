import type { Api, AssistantMessage, Model, ToolCall } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSafetyReviewPrompt,
  reviewCommandSafety,
  SAFETY_MODEL_API,
  SAFETY_MODEL_ID,
  SAFETY_MODEL_PROVIDER,
} from "./ai-reviewer.ts";
import { type SafetyReview, SafetyReviewSchema } from "./safety-review.ts";

const model: Model<typeof SAFETY_MODEL_API> = {
  id: SAFETY_MODEL_ID,
  name: SAFETY_MODEL_ID,
  api: "openai-codex-responses",
  provider: SAFETY_MODEL_PROVIDER,
  baseUrl: "https://example.com",
  reasoning: true,
  input: ["text"],
  cost: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  },
  contextWindow: 128000,
  maxTokens: 4096,
};

const safeReview = {
  classification: "safe",
  commandDescription: "一覧を表示します。",
  classificationReason: "読み取り専用の操作です。",
} satisfies SafetyReview;

function toolCall(overrides: Partial<ToolCall> = {}): ToolCall {
  return { type: "toolCall", id: "call-1", name: "report_safety_review", arguments: safeReview, ...overrides };
}

function assistantMessage(
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"] = "toolUse",
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
      },
    },
    stopReason,
    timestamp: Date.now(),
  };
}

function context(options: {
  foundModel?: Model<Api>;
  signal?: AbortSignal;
  complete?: ExtensionContext["modelRegistry"]["complete"];
} = {}): Parameters<typeof reviewCommandSafety>[1] {
  return {
    cwd: "/repo",
    signal: options.signal,
    isProjectTrusted: () => false,
    modelRegistry: {
      complete: options.complete ?? (async () => assert.fail("モデルは呼び出されないはずです。")),
      find(provider, modelId) {
        return provider === SAFETY_MODEL_PROVIDER && modelId === SAFETY_MODEL_ID ? options.foundModel : undefined;
      },
    },
  };
}

describe("buildSafetyReviewPrompt", () => {
  it("通常起動時はコマンドとCWDを含め、サンドボックス向けの基準は追加しない", (t) => {
    t.mock.property(process, "env", { ...process.env, PI_EXECUTION_ENV: undefined });
    const prompt = buildSafetyReviewPrompt("ls -la", "/repo", false);

    assert.match(prompt, /CWD: \/repo/);
    assert.match(prompt, /ls -la/);
    assert.doesNotMatch(prompt, /Microsandbox/);
  });

  it("Microsandbox内ではVM内に閉じた操作とホスト共有データを区別するよう指示する", (t) => {
    t.mock.property(process, "env", { ...process.env, PI_EXECUTION_ENV: "microsandbox" });
    const prompt = buildSafetyReviewPrompt("pnpm test", "/repo", false);

    assert.match(prompt, /MicrosandboxのVM内/);
  });

  it("信頼済みプロジェクトでは組み込みの許可コマンドをプロンプトに含める", () => {
    const prompt = buildSafetyReviewPrompt("ls -la", "/repo", true);

    assert.match(prompt, /^- git status$/m);
  });
});

describe("reviewCommandSafety", () => {
  it("判定ツールを指定してPiのレジストリーを呼び、ツール引数をSafetyReviewとして返す", async (t) => {
    const complete = t.mock.fn<ExtensionContext["modelRegistry"]["complete"]>(async () =>
      assistantMessage([toolCall()])
    );
    const { signal } = new AbortController();

    const review = await reviewCommandSafety("ls -la", context({ foundModel: model, complete, signal }));

    assert.deepEqual(review, safeReview);
    assert.equal(complete.mock.callCount(), 1);
    const call = complete.mock.calls[0];
    assert.ok(call);
    const [requestModel, requestContext, options] = call.arguments;
    assert.equal(requestModel, model);
    assert.match(JSON.stringify(requestContext.messages), /ls -la/);
    assert.equal(requestContext.tools?.length, 1);
    assert.equal(requestContext.tools[0]?.name, "report_safety_review");
    assert.equal(requestContext.tools[0]?.parameters, SafetyReviewSchema);
    assert.deepEqual(requestContext.tools[0]?.constrainedSampling, { type: "json_schema", strict: "prefer" });
    assert.deepEqual(options, {
      maxTokens: 800,
      timeoutMs: 30_000,
      reasoningEffort: "low",
      toolChoice: "required",
      signal,
    });
  });

  it("モデルが見つからない場合はunknownにする", async () => {
    const review = await reviewCommandSafety("ls", context());

    assert.equal(review.classification, "unknown");
    assert.match(review.classificationReason, /モデル.*見つかりません/);
  });

  it("モデルのAPIが想定と異なる場合はunknownにする", async () => {
    const mismatchedModel: Model<Api> = { ...model, api: "openai-responses" };
    const review = await reviewCommandSafety("ls", context({ foundModel: mismatchedModel }));

    assert.equal(review.classification, "unknown");
    assert.match(review.classificationReason, /API.*openai-codex-responses/);
  });

  it("Piが返した認証エラーを根拠にしてunknownにする", async () => {
    const complete = async () => ({ ...assistantMessage([], "error"), errorMessage: "APIキーがありません。" });
    const review = await reviewCommandSafety("ls", context({ foundModel: model, complete }));

    assert.equal(review.classification, "unknown");
    assert.match(review.classificationReason, /APIキー/);
  });

  it("モデル呼び出しが例外を投げた場合はunknownにする", async () => {
    const complete = async () => {
      throw new Error("network error");
    };
    const review = await reviewCommandSafety("ls", context({ foundModel: model, complete }));

    assert.equal(review.classification, "unknown");
    assert.match(review.classificationReason, /network error/);
  });

  const invalidResponses = [
    ["テキストで判定が返された場合", assistantMessage([{ type: "text", text: JSON.stringify(safeReview) }], "stop")],
    ["ツール呼び出しがない場合", assistantMessage([])],
    ["判定ツールが複数呼ばれた場合", assistantMessage([toolCall(), toolCall({ id: "call-2" })])],
    ["別のツールが呼ばれた場合", assistantMessage([toolCall({ name: "other_tool" })])],
    ["別の名前空間のツールが呼ばれた場合", assistantMessage([toolCall({ namespace: "other_namespace" })])],
    ["ツール引数の解析エラーがある場合", assistantMessage([toolCall({ argumentsError: "invalid JSON" })])],
    ["ツール引数がスキーマに合わない場合", assistantMessage([toolCall({ arguments: { classification: "safe" } })])],
    ["出力上限で応答が途切れた場合", assistantMessage([toolCall()], "length")],
    ["応答がキャンセルされた場合", assistantMessage([toolCall()], "aborted")],
  ] as const;

  for (const [testName, response] of invalidResponses) {
    it(`${testName}はunknownにする`, async () => {
      const complete = async () => response;
      const review = await reviewCommandSafety("ls", context({ foundModel: model, complete }));

      assert.equal(review.classification, "unknown");
    });
  }
});
