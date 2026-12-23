import { emptyKVConfig } from "../KVConfig.js";
import {
  kvConfigToLLMPredictionConfig,
  llmPredictionConfigToKVConfig,
} from "./llmPredictionConfig.js";

describe("llmPredictionConfig conversationStartDate", () => {
  it("round-trips through KV config", () => {
    const kvConfig = llmPredictionConfigToKVConfig({ conversationStartDate: "2026-12-20" });
    expect(kvConfigToLLMPredictionConfig(kvConfig).conversationStartDate).toBe("2026-12-20");
  });

  it("is omitted when unset", () => {
    expect(
      kvConfigToLLMPredictionConfig(emptyKVConfig, { useDefaultsForMissingKeys: true })
        .conversationStartDate,
    ).toBeUndefined();
  });
});
