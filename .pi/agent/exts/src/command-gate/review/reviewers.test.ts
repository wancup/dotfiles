import type { Api, AssistantMessage, Model, ToolCall } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionContext,
  ToolCallEvent,
  ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import commandGate from "../index.ts";
import { buildHostReviewPrompt, reviewHostCommand } from "./host-reviewer.ts";
import { SAFETY_MODEL_API, SAFETY_MODEL_ID, SAFETY_MODEL_PROVIDER } from "./review-model.ts";
import { type SafetyReview, SafetyReviewSchema } from "./safety-review.ts";
import { buildTranscript } from "./transcript.ts";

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
} = {}): Parameters<typeof reviewHostCommand>[1] {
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

describe("buildHostReviewPrompt", () => {
  it("実行環境変数に関係なく、コマンドとCWDを含むホスト専用プロンプトを作る", (t) => {
    t.mock.property(process, "env", { ...process.env, PI_EXECUTION_ENV: "microsandbox" });
    const prompt = buildHostReviewPrompt("ls -la", "/repo", false);

    assert.match(prompt, /CWD: \/repo/);
    assert.match(prompt, /ls -la/);
    assert.doesNotMatch(prompt, /Microsandbox/);
  });

  it("信頼済みプロジェクトでは組み込みの許可コマンドをプロンプトに含める", () => {
    const prompt = buildHostReviewPrompt("ls -la", "/repo", true);

    assert.match(prompt, /^- git status$/m);
  });
});

describe("buildTranscript", () => {
  it("ユーザーのテキストと過去のツール入力だけを残し、今回の並列呼び出しは除く", () => {
    const transcript = buildTranscript([
      {
        role: "user",
        content: [{ type: "text", text: "テストして" }, { type: "image", data: "abc", mimeType: "image/png" }],
        timestamp: 0,
      },
      assistantMessage([
        { type: "thinking", thinking: "推論" },
        { type: "text", text: "説明" },
        toolCall({ name: "write", arguments: { path: "check.ts", content: "run()" } }),
      ]),
      {
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "write",
        content: [{ type: "text", text: "出力" }],
        isError: false,
        timestamp: 0,
      },
      assistantMessage([toolCall({ id: "sibling" }), toolCall({ id: "current" })]),
    ], "current");
    assert.deepEqual(transcript, [
      { role: "user", text: "テストして" },
      { role: "tool", text: "write: {\"path\":\"check.ts\",\"content\":\"run()\"}" },
    ]);
  });

  it("直近のユーザー指示5件とツール呼び出し20件を時系列順に残す", () => {
    const transcript = buildTranscript([
      ...Array.from({ length: 6 }, (_, i) => ({ role: "user" as const, content: `指示${i}`, timestamp: i })),
      assistantMessage(Array.from({ length: 21 }, (_, i) => toolCall({ name: "read", arguments: { i } }))),
    ], "current");
    assert.equal(transcript.length, 25);
    assert.equal(transcript[0]?.text, "指示1");
    assert.equal(transcript[5]?.text, "read: {\"i\":1}");
    assert.equal(transcript.at(-1)?.text, "read: {\"i\":20}");
  });

  it("各項目を4,000文字、全体を20,000文字に制限し、古い履歴から省く", () => {
    const transcript = buildTranscript([
      { role: "user", content: "古い指示", timestamp: 0 },
      assistantMessage(Array.from({ length: 5 }, () => toolCall({ arguments: { text: "x".repeat(5000) } }))),
      { role: "user", content: "最新", timestamp: 1 },
    ], "current");
    assert.deepEqual(transcript.map(({ text }) => text.length), [3998, 4000, 4000, 4000, 4000, 2]);
    assert.equal(transcript.at(-1)?.text, "最新");
  });
});

function setupGate(t: TestContext, responses: AssistantMessage[], options: {
  env?: string;
  trusted?: boolean;
  hasUI?: boolean;
  choice?: string;
} = {}) {
  t.mock.property(process, "env", {
    ...process.env,
    PI_EXECUTION_ENV: options.env ?? "microsandbox",
    WEZTERM_PANE: "",
  });
  let handle!: (event: ToolCallEvent, ctx: ExtensionContext) => Promise<ToolCallEventResult | undefined>;
  let reset!: () => Promise<void>;
  commandGate({
    on(event: string, handler: typeof handle & typeof reset) {
      if (event === "tool_call") handle = handler;
      if (event === "session_start") reset = handler;
    },
  } as unknown as ExtensionAPI);
  const controller = new AbortController();
  const complete = t.mock.fn<ExtensionContext["modelRegistry"]["complete"]>(async () => responses.shift()!);
  const select = t.mock.fn<ExtensionContext["ui"]["select"]>(async () => options.choice);
  const buildSessionProjection = t.mock.fn(() => ({
    messages: [{ role: "user", content: "テストして", timestamp: 0 }],
  }));
  const ctx = {
    ...context({ foundModel: model, complete, signal: controller.signal }),
    isProjectTrusted: () => options.trusted ?? true,
    mode: "rpc",
    hasUI: options.hasUI ?? true,
    ui: { select, notify: t.mock.fn() },
    sessionManager: { buildSessionProjection },
  } as unknown as ExtensionContext;
  const run = (command: string) =>
    handle({ type: "tool_call", toolName: "bash", toolCallId: "current", input: { command } }, ctx);
  return { run, reset, complete, select, buildSessionProjection, controller };
}

function screen(needsReview: boolean) {
  return assistantMessage([toolCall({ name: "screen_command", arguments: { needsReview } })]);
}

function decide(decision: string, reason = "判定根拠") {
  return assistantMessage([
    toolCall({ name: "report_decision", arguments: { decision, commandDescription: "説明", reason } }),
  ]);
}

describe("command-gate", () => {
  for (const [env, trusted] of [["host", true], ["microsandbox", false]] as const) {
    it(`${env}（trusted=${trusted}）では静的禁止とセッション許可を適用し、履歴を送らない`, async (t) => {
      const response = assistantMessage([toolCall({ arguments: { ...safeReview, classification: "unknown" } })]);
      const gate = setupGate(t, [response, response], { env, trusted, choice: "セッション中は常に許可" });
      assert.equal((await gate.run("npm install"))?.block, true);
      assert.equal(gate.complete.mock.callCount(), 0);
      assert.equal(await gate.run("node script.js"), undefined);
      assert.equal(await gate.run("node script.js"), undefined);
      assert.equal(gate.select.mock.callCount(), 1);
      assert.deepEqual(gate.select.mock.calls[0]?.arguments[1], ["一回だけ許可", "セッション中は常に許可", "拒否"]);
      await gate.reset();
      await gate.run("node script.js");
      assert.equal(gate.complete.mock.callCount(), 2);
      assert.equal(gate.buildSessionProjection.mock.callCount(), 0);
    });
  }

  it("信頼済みmsbでは静的禁止を適用せず、一次判定で許可なら確認も再判定もしない", async (t) => {
    const gate = setupGate(t, [screen(false)]);
    assert.equal(await gate.run("npm install"), undefined);
    assert.equal(gate.complete.mock.callCount(), 1);
    assert.equal(gate.select.mock.callCount(), 0);
  });

  it("同じモデル・ポリシー・入力で再判定し、許可できれば確認を省く", async (t) => {
    const gate = setupGate(t, [screen(true), decide("allow")]);
    const command = `node check.ts # ${"a".repeat(21_000)}末尾`;
    assert.equal(await gate.run(command), undefined);
    assert.equal(gate.select.mock.callCount(), 0);
    assert.equal(gate.buildSessionProjection.mock.callCount(), 1);
    const calls = gate.complete.mock.calls.map((call) => call.arguments);
    assert.equal(calls.length, 2);
    const [firstModel, first, firstOptions] = calls[0]!;
    const [secondModel, second, secondOptions] = calls[1]!;
    assert.equal(firstModel, model);
    assert.equal(secondModel, model);
    assert.match(first.systemPrompt ?? "", /Microsandbox/);
    assert.equal(first.systemPrompt, second.systemPrompt);
    assert.deepEqual(first.messages[0]?.content, second.messages[0]?.content);
    const input = JSON.stringify(first.messages);
    assert.ok(input.includes(command));
    assert.match(input, /テストして/);
    assert.match(input, /\/repo/);
    assert.deepEqual(first.tools?.map((tool) => tool.name), ["screen_command"]);
    assert.deepEqual(second.tools?.map((tool) => tool.name), ["report_decision"]);
    const common = { signal: gate.controller.signal, toolChoice: "required", maxRetries: 0 };
    assert.deepEqual(firstOptions, { ...common, maxTokens: 512, timeoutMs: 15_000, reasoningEffort: "low" });
    assert.deepEqual(secondOptions, { ...common, maxTokens: 2048, timeoutMs: 30_000, reasoningEffort: "medium" });
  });

  it("askでは実行のたびに2択で確認する", async (t) => {
    const gate = setupGate(t, [screen(true), decide("ask"), screen(true), decide("ask")], { choice: "一回だけ許可" });
    assert.equal(await gate.run("git push"), undefined);
    assert.equal(await gate.run("git push"), undefined);
    assert.equal(gate.select.mock.callCount(), 2);
    const [prompt, choices] = gate.select.mock.calls[0]!.arguments;
    assert.deepEqual(choices, ["一回だけ許可", "拒否"]);
    assert.match(prompt, /AI判定: 要確認/);
    assert.match(prompt, /判定根拠/);
  });

  it("denyは確認せず理由を返して拒否する", async (t) => {
    const gate = setupGate(t, [screen(true), decide("deny")]);
    assert.deepEqual(await gate.run("node script.js"), { block: true, reason: "判定根拠" });
    assert.equal(gate.select.mock.callCount(), 0);
  });

  it("UIがなければaskを拒否する", async (t) => {
    const gate = setupGate(t, [screen(true), decide("ask")], { hasUI: false });
    assert.equal((await gate.run("git push"))?.block, true);
    assert.equal(gate.select.mock.callCount(), 0);
  });

  const failures = [
    ["一次判定の形式不正", [
      assistantMessage([toolCall({ name: "screen_command", arguments: { needsReview: "false" } })]),
    ]],
    ["一次判定のAPIエラー", [assistantMessage([], "error")]],
    ["二次判定の出力途切れ", [screen(true), assistantMessage([], "length")]],
    ["二次判定の不明な決定", [screen(true), decide("safe")]],
    ["二次判定の根拠が空白", [screen(true), decide("allow", " ")]],
  ] as const;
  for (const [name, responses] of failures) {
    it(`${name}では再試行せず確認し、許可されなければ拒否する`, async (t) => {
      const gate = setupGate(t, [...responses], { choice: "拒否" });
      assert.equal((await gate.run("ls"))?.block, true);
      assert.equal(gate.complete.mock.callCount(), responses.length);
      assert.equal(gate.select.mock.callCount(), 1);
      assert.match(gate.select.mock.calls[0]!.arguments[0], /安全性判定に失敗/);
    });
  }

  it("判定中のキャンセルでは再判定や確認を行わず実行を中止する", async (t) => {
    const gate = setupGate(t, []);
    gate.complete.mock.mockImplementationOnce(async () => {
      gate.controller.abort();
      return screen(true);
    });
    assert.equal((await gate.run("ls"))?.block, true);
    assert.equal(gate.complete.mock.callCount(), 1);
    assert.equal(gate.select.mock.callCount(), 0);
  });
});

describe("reviewHostCommand", () => {
  it("判定ツールを指定してPiのレジストリーを呼び、ツール引数をSafetyReviewとして返す", async (t) => {
    const complete = t.mock.fn<ExtensionContext["modelRegistry"]["complete"]>(async () =>
      assistantMessage([toolCall()])
    );
    const { signal } = new AbortController();

    const review = await reviewHostCommand("ls -la", context({ foundModel: model, complete, signal }));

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
    const review = await reviewHostCommand("ls", context());

    assert.equal(review.classification, "unknown");
    assert.match(review.classificationReason, /モデル.*見つかりません/);
  });

  it("モデルのAPIが想定と異なる場合はunknownにする", async () => {
    const mismatchedModel: Model<Api> = { ...model, api: "openai-responses" };
    const review = await reviewHostCommand("ls", context({ foundModel: mismatchedModel }));

    assert.equal(review.classification, "unknown");
    assert.match(review.classificationReason, /API.*openai-codex-responses/);
  });

  it("Piが返した認証エラーを根拠にしてunknownにする", async () => {
    const complete = async () => ({ ...assistantMessage([], "error"), errorMessage: "APIキーがありません。" });
    const review = await reviewHostCommand("ls", context({ foundModel: model, complete }));

    assert.equal(review.classification, "unknown");
    assert.match(review.classificationReason, /APIキー/);
  });

  it("モデル呼び出しが例外を投げた場合はunknownにする", async () => {
    const complete = async () => {
      throw new Error("network error");
    };
    const review = await reviewHostCommand("ls", context({ foundModel: model, complete }));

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
      const review = await reviewHostCommand("ls", context({ foundModel: model, complete }));

      assert.equal(review.classification, "unknown");
    });
  }
});
