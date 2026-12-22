import { hasApi, type OpenAICodexResponsesOptions, type Tool } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { fallbackReview, type SafetyReview, SafetyReviewSchema, validateSafetyReview } from "./safety-review.ts";

export const SAFETY_MODEL_PROVIDER = "openai-codex";
export const SAFETY_MODEL_ID = "gpt-6-luna";
export const SAFETY_MODEL_API = "openai-codex-responses";

type SafetyReviewContext = Pick<ExtensionContext, "cwd" | "signal" | "isProjectTrusted"> & {
  modelRegistry: Pick<ExtensionContext["modelRegistry"], "find" | "complete">;
};

const safetyReviewTool = {
  name: "report_safety_review",
  description: "bashコマンドの安全性判定を返す。コマンドは実行しない。",
  parameters: SafetyReviewSchema,
  constrainedSampling: { type: "json_schema", strict: "prefer" },
} satisfies Tool;

const DEFAULT_ALLOWED_COMMANDS = [
  "gh issue list",
  "gh issue view",
  "gh pr checks",
  "gh pr list",
  "gh pr status",
  "gh pr view",
  "gh pr diff",
  "gh run list",
  "gh run view",
  "gh workflow list",
  "gh workflow view",
  "git diff",
  "git log",
  "git ls-files",
  "git rev-parse",
  "git show",
  "git status",
];

function formatDefaultAllowedCommands(): string[] {
  return [
    "",
    "組み込みの許可コマンド:",
    ...DEFAULT_ALLOWED_COMMANDS.map((allowedCommand) => `- ${allowedCommand}`),
    "",
    "上記のコマンドは読み取り専用の操作として使う場合は原則としてsafeに分類してください。ただし、引数や追加操作も含めてコマンド全体の安全性を判定してください。",
  ];
}

function formatMicrosandboxGuidance(): string[] {
  if (process.env.PI_EXECUTION_ENV !== "microsandbox") return [];

  return [
    "実行環境: MicrosandboxのVM内",
    "- 対象と影響がVM内に閉じると判断でき、一時ファイル、キャッシュ、生成物だけを作成・更新・削除する操作は、CWD外であっても、ほかに安全性の懸念がなければsafeに分類する",
    "- プロジェクト、設定、Gitの管理領域などはホストからマウントされている場合がある。VM内という理由だけで、共有データの破壊的な変更、秘密情報の取り扱い、外部サービスへの変更をsafeにしない。安全性に関わる影響が不明な場合はunknownに分類する",
    "",
  ];
}

export function buildSafetyReviewPrompt(
  command: string,
  cwd: string,
  isProjectTrusted: boolean,
): string {
  return [
    "あなたはローカル開発環境で実行されるbashコマンドの安全性を判定するセキュリティレビュアーです。",
    "書き込みや削除の有無だけではなく、操作の対象・目的・範囲と、既存データやユーザー環境への影響を評価してください。",
    "",
    "判定ラベル:",
    "- safe: 読み取り専用の情報取得や状態確認、または対象と影響が限定され、有害な影響がないと判断できる安全な開発操作",
    "- dangerous: 通常のソースやユーザーデータの削除、意図しない破壊的な上書き、権限変更、所有者変更、インストール、外部コード実行、秘密情報の表示や外部送信など、ユーザー環境に有害な影響を与え得る操作",
    "- unknown: 対象、展開結果、処理内容など、安全性を判断するために必要な情報が不足している操作。内容不明のスクリプト実行などを含む",
    "",
    "安全性と実行成否の区別:",
    "- 判定対象はユーザー環境への有害な影響であり、コマンドが正常に実行・完了できるかではない",
    "- ディレクトリの未作成・存在未確認、リダイレクトの失敗、コマンドの非ゼロ終了、後続コマンドが実行されない可能性など、単なる実行失敗の可能性だけを理由にunknownやdangerousにしない。ほかに安全性の懸念がなければsafeに分類する",
    "- ただし、失敗時や後続コマンドの実行によってデータ破壊や秘密情報の漏えいなどの有害な影響が生じ得る場合は、その影響を判定対象にする。安全性に関わる情報が不足する場合はunknownに分類する",
    "",
    "プロジェクト内の安全な開発操作:",
    "- プロジェクト内とはCWD配下を指す。相対パスはCWDを基準に解釈し、`../`などで範囲外に出る対象は含めない",
    "- 対象と影響が限定されたファイル・ディレクトリの作成、編集、整形、ビルド成果物の生成・更新は、有害な影響がないと判断できる場合にsafeに分類する。既存ファイルへの書き込みや上書きという理由だけでdangerousにしない",
    "- CWD配下の一時ファイルや生成物の削除も、対象が限定され、安全な後片付けだと判断できる場合はsafeに分類する。通常のソースやユーザーデータの削除はこの例外に含めない",
    "- 対象が一時ファイルや生成物なのか、削除範囲が限定されているのか判断できない場合は、推測でsafeにせずunknownに分類する",
    "- CWD外への書き込みや削除は、この安全な開発操作の基準で自動許可しない。ただし、以下の一時書き込みの基準は別途適用する",
    "",
    "変数展開・コマンド置換・複合コマンド:",
    "- 構文だけを理由にunknownにしない。各操作、対象、安全性に関わる展開結果を判断できる場合は、コマンド全体の影響を評価する",
    "- 全体が安全な操作のみならsafe、有害な操作を含むならdangerous、安全性に関わる重要な情報が不足する場合はunknownに分類する",
    "",
    "一時ディレクトリへの書き込み:",
    "- `/tmp/`またはCWD直下の`.__tmp/`におけるファイルやディレクトリの作成、書き込み、上書きは、ほかに危険な操作を含まない限りsafeに分類する",
    "",
    ...formatMicrosandboxGuidance(),
    `判定結果は${safetyReviewTool.name}を1回だけ呼び出して返してください。`,
    "",
    `CWD: ${cwd}`,
    "実行予定のbashコマンド:",
    command,
    ...(isProjectTrusted ? formatDefaultAllowedCommands() : []),
  ].join("\n");
}

function failedReview(reason: string): SafetyReview {
  return fallbackReview(`安全性判定モデルの呼び出しに失敗しました: ${reason}`);
}

export async function reviewCommandSafety(command: string, ctx: SafetyReviewContext): Promise<SafetyReview> {
  const model = ctx.modelRegistry.find(SAFETY_MODEL_PROVIDER, SAFETY_MODEL_ID);
  if (!model) {
    return fallbackReview(`安全性判定モデル ${SAFETY_MODEL_PROVIDER}/${SAFETY_MODEL_ID} が見つかりませんでした。`);
  }

  if (!hasApi(model, SAFETY_MODEL_API)) {
    return fallbackReview(
      `安全性判定モデル ${SAFETY_MODEL_PROVIDER}/${SAFETY_MODEL_ID} のAPIが${SAFETY_MODEL_API}ではありませんでした: ${model.api}`,
    );
  }

  try {
    const options: OpenAICodexResponsesOptions = {
      maxTokens: 800,
      timeoutMs: 30_000,
      reasoningEffort: "low",
      toolChoice: "required",
    };
    if (ctx.signal) options.signal = ctx.signal;

    const prompt = buildSafetyReviewPrompt(command, ctx.cwd, ctx.isProjectTrusted());
    const response = await ctx.modelRegistry.complete(
      model,
      {
        tools: [safetyReviewTool],
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: prompt }],
            timestamp: Date.now(),
          },
        ],
      },
      options,
    );

    if (response.stopReason === "error") {
      return failedReview(response.errorMessage ?? "原因不明");
    }

    const calls = response.content.filter((content) => content.type === "toolCall");
    const [call] = calls;
    if (
      response.stopReason !== "toolUse" || calls.length !== 1 || call?.name !== safetyReviewTool.name
      || call.namespace !== undefined || call.argumentsError !== undefined
    ) {
      return fallbackReview("安全性判定モデルから有効な判定を1件取得できませんでした。");
    }

    return validateSafetyReview(call.arguments);
  } catch (error) {
    return failedReview(error instanceof Error ? error.message : String(error));
  }
}
