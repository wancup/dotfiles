import { type Static, Type } from "typebox";
import { Check } from "typebox/value";

export const SafetyReviewSchema = Type.Object(
  {
    classification: Type.Enum(["safe", "dangerous", "unknown"], { type: "string" }),
    commandDescription: Type.String({
      description: "コマンド自体が何をするかを日本語で簡潔に説明する。分類理由は含めない。",
    }),
    classificationReason: Type.String({
      description: "この分類にした判断根拠を日本語で簡潔に説明する。コマンド説明は繰り返さない。",
    }),
  },
  { additionalProperties: false },
);

export type SafetyReview = Static<typeof SafetyReviewSchema>;

export const DEFAULT_UNKNOWN_COMMAND_DESCRIPTION = "コマンドの動作内容を確認できませんでした。";
const DEFAULT_UNKNOWN_CLASSIFICATION_REASON = "AIによる安全性判定結果を解析できませんでした。";

export function fallbackReview(classificationReason: string): SafetyReview {
  return {
    classification: "unknown",
    commandDescription: DEFAULT_UNKNOWN_COMMAND_DESCRIPTION,
    classificationReason,
  };
}

export function validateSafetyReview(value: unknown): SafetyReview {
  if (!Check(SafetyReviewSchema, value)) {
    return fallbackReview(DEFAULT_UNKNOWN_CLASSIFICATION_REASON);
  }

  const commandDescription = value.commandDescription.trim();
  const classificationReason = value.classificationReason.trim();
  if (!commandDescription || !classificationReason) {
    return fallbackReview(DEFAULT_UNKNOWN_CLASSIFICATION_REASON);
  }

  return { classification: value.classification, commandDescription, classificationReason };
}
