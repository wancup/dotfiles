import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fallbackReview, validateSafetyReview } from "./safety-review.ts";

describe("validateSafetyReview", () => {
  for (const classification of ["safe", "dangerous", "unknown"]) {
    it(`${classification}の判定を保持し、説明の前後の空白を除く`, () => {
      assert.deepEqual(
        validateSafetyReview({
          classification,
          commandDescription: " コマンドの説明です。 ",
          classificationReason: "分類の根拠です。\n",
        }),
        {
          classification,
          commandDescription: "コマンドの説明です。",
          classificationReason: "分類の根拠です。",
        },
      );
    });
  }

  const valid = {
    classification: "safe",
    commandDescription: "ファイル一覧を表示します。",
    classificationReason: "読み取り専用の操作です。",
  };
  const invalidReviews = [
    ["分類ラベルが定義外", { ...valid, classification: "安全" }],
    ["必須の説明が欠落", { classification: "safe", classificationReason: "読み取り専用の操作です。" }],
    ["分類根拠が文字列ではない", { ...valid, classificationReason: true }],
    ["定義外のフィールドがある", { ...valid, extra: true }],
    ["コマンド説明が空白だけ", { ...valid, commandDescription: " \n" }],
    ["分類根拠が空文字列", { ...valid, classificationReason: "" }],
  ] as const;

  for (const [testName, value] of invalidReviews) {
    it(`${testName}なら判定結果を破棄する`, () => {
      assert.deepEqual(validateSafetyReview(value), fallbackReview("AIによる安全性判定結果を解析できませんでした。"));
    });
  }
});

describe("fallbackReview", () => {
  it("指定した説明を分類根拠にしたunknown判定を作る", () => {
    assert.deepEqual(fallbackReview("失敗しました。"), {
      classification: "unknown",
      commandDescription: "コマンドの動作内容を確認できませんでした。",
      classificationReason: "失敗しました。",
    });
  });
});
