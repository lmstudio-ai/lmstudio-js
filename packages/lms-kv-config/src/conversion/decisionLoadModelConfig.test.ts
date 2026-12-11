import { decisionLlamaLoadConfigSchematics } from "../schema.js";
import {
  decisionLoadModelConfigToKVConfig,
  kvConfigToDecisionLoadModelConfig,
} from "./decisionLoadModelConfig.js";

test("manual decision controls round-trip without chat keys, including context and physical batching", () => {
  const requested = {
    contextLength: 8192,
    autoFit: false,
    maxParallelPredictions: 6,
    useUnifiedKvCache: false,
    gpu: { ratio: 0.5, disabledGpus: [1] },
    evalBatchSize: 1024,
    physicalBatchSize: 256,
    tryMmap: false,
    flashAttention: true,
    llamaVCacheQuantizationType: "q8_0" as const,
  };
  const config = decisionLoadModelConfigToKVConfig(requested);
  expect(config.fields.some(field => field.key.startsWith("llm."))).toBe(false);
  expect(kvConfigToDecisionLoadModelConfig(config)).toMatchObject(requested);
});

test.each([
  { contextLength: 4096 },
  { autoFit: false },
  { autoFit: true },
  { gpu: { ratio: 0.5 } },
])("SDK load controls %p produce only settings accepted by decision preflight", requested => {
  const config = decisionLoadModelConfigToKVConfig(requested);
  // Preflight rejects unknown decision fields; a round-trip alone can silently drop them.
  expect(decisionLlamaLoadConfigSchematics.getLenientZodSchema().parse(config)).toEqual(config);
  expect(kvConfigToDecisionLoadModelConfig(config)).toMatchObject(requested);
});

test("partial conversion does not manufacture defaults or overwrite inherited settings", () => {
  expect(kvConfigToDecisionLoadModelConfig({ fields: [] })).toEqual({});
  const partial = decisionLoadModelConfigToKVConfig({ physicalBatchSize: 128 });
  expect(partial.fields).toEqual([{ key: "decision.load.llama.physicalBatchSize", value: 128 }]);
  expect(kvConfigToDecisionLoadModelConfig(partial)).toEqual({ physicalBatchSize: 128 });
});

test("AutoFit readback omits manual context from the SDK load config", () => {
  const readback = decisionLlamaLoadConfigSchematics.buildPartialConfig({
    "llama.autoFit": true,
    "contextLength": 8192,
  });
  const converted = kvConfigToDecisionLoadModelConfig(readback);
  expect(converted.autoFit).toBe(true);
  expect(converted.contextLength).toBeUndefined();
});

test.each([
  [{ loadMode: "mlock" as const }, { tryMmap: false, keepModelInMemory: true, tryDirectIO: false }],
  [{}, {}],
])("readback with defaults reports only the server's load mode: %j", (values, expected) => {
  const readback = decisionLlamaLoadConfigSchematics.buildPartialConfig(values);
  const { tryMmap, keepModelInMemory, tryDirectIO } = kvConfigToDecisionLoadModelConfig(readback, {
    useDefaultsForMissingKeys: true,
  });
  expect({ tryMmap, keepModelInMemory, tryDirectIO }).toEqual(expected);
});
