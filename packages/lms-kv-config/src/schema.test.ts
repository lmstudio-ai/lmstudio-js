import {
  llmLoadModelConfigSchema,
  llmPredictionConfigInputSchema,
  type KVConfig,
  type LLMLoadModelConfig,
  serializedKVConfigSchematicsSchema,
} from "@lmstudio/lms-shared-types";
import {
  kvConfigField,
  filterKVConfig,
  KVConfigSchematics,
  KVConfigSchematicsBuilder,
  makeKVConfigFromFields,
} from "./KVConfig.js";
import { decisionLoadModelConfigToKVConfig } from "./conversion/decisionLoadModelConfig.js";
import {
  kvConfigToLLMLoadModelConfig,
  llmLoadModelConfigToKVConfig,
} from "./conversion/llmLoadModelConfig.js";
import {
  kvConfigToLLMPredictionConfig,
  llmPredictionConfigToKVConfig,
} from "./conversion/llmPredictionConfig.js";
import {
  defaultLlmLoadPromptTemplate,
  globalConfigSchematics,
  llmLlamaLoadConfigSchematics,
  llmLlamaMoeLoadConfigSchematics,
  llmLoadSchematics,
  llmMlxLoadConfigSchematics,
  llmOmlxLoadConfigSchematics,
  llmOmlxPredictionConfigSchematics,
  llmVllmLoadConfigSchematics,
  llmVllmPredictionConfigSchematics,
  llmYuzuLoadConfigSchematics,
  llmYuzuPredictionConfigSchematics,
} from "./schema.js";
import { kvValueTypesLibrary } from "./valueTypes.js";
import { requiresPrivilegedConfigWrite } from "./privilegedConfig.js";

describe("lazy PLE load configuration", () => {
  test("unsupported engines discard lazy mode while preserving shared load overrides", () => {
    const config = llmLoadModelConfigToKVConfig({ contextLength: 4096, lazyMode: "on" });
    for (const schematics of [
      llmMlxLoadConfigSchematics,
      llmOmlxLoadConfigSchematics,
      llmVllmLoadConfigSchematics,
      llmYuzuLoadConfigSchematics,
    ]) {
      const filtered = kvConfigToLLMLoadModelConfig(schematics.filterConfig(config));
      expect(filtered.contextLength).toBe(4096);
      expect(filtered.lazyMode).toBeUndefined();
    }
  });

  test.each(["auto", "on", "off"] as const)("round-trips SDK mode %s through KV", lazyMode => {
    const sdkConfig = llmLoadModelConfigSchema.parse({ lazyMode });
    const config = llmLoadModelConfigToKVConfig(sdkConfig);
    expect(globalConfigSchematics.access(config, "llm.load.lazyMode")).toBe(lazyMode);
    expect(
      kvConfigToLLMLoadModelConfig(llmLlamaLoadConfigSchematics.filterConfig(config)).lazyMode,
    ).toBe(lazyMode);
  });

  test("rejects invalid modes when decoding generic select values", () => {
    const config = makeKVConfigFromFields([kvConfigField("llm.load.lazyMode", "invalid")]);
    expect(() => kvConfigToLLMLoadModelConfig(config)).toThrow();
  });
});

describe("Flash Attention load configuration", () => {
  test.each([
    [true, "on"],
    [false, "off"],
    ["auto", "auto"],
  ] as const)("SDK value %p maps to KV mode %s and back", (flashAttention, mode) => {
    const config = llmLoadModelConfigToKVConfig(llmLoadModelConfigSchema.parse({ flashAttention }));
    expect(globalConfigSchematics.access(config, "llm.load.flashAttention")).toBe(mode);
    expect(
      kvConfigToLLMLoadModelConfig(llmLlamaLoadConfigSchematics.filterConfig(config))
        .flashAttention,
    ).toBe(flashAttention);
  });

  test("defaults to auto", () => {
    expect(
      kvConfigToLLMLoadModelConfig({ fields: [] }, { useDefaultsForMissingKeys: true })
        .flashAttention,
    ).toBe("auto");
  });
});

test.each([
  ["llm.load", llmLoadModelConfigToKVConfig],
  ["decision.load", decisionLoadModelConfigToKVConfig],
] as const)("%s keeps the SDK's mmap, mlock, and direct I/O keys", (scope, toKVConfig) => {
  const config = toKVConfig({ tryMmap: false, keepModelInMemory: true, tryDirectIO: true });
  expect(config.fields).toEqual(
    expect.arrayContaining([
      { key: `${scope}.llama.tryMmap`, value: false },
      { key: `${scope}.llama.keepModelInMemory`, value: true },
      { key: `${scope}.llama.tryDirectIO`, value: true },
    ]),
  );
});

describe("SDK mmap, mlock, and direct I/O readback", () => {
  const mlock = { tryMmap: false, keepModelInMemory: true, tryDirectIO: false };
  const olderServerFields = [
    { key: "llm.load.llama.tryMmap", value: true },
    { key: "llm.load.llama.keepModelInMemory", value: true },
    { key: "llm.load.llama.tryDirectIO", value: false },
  ];

  test.each<[string, KVConfig["fields"], LLMLoadModelConfig]>([
    ["a load mode", [{ key: "llm.load.loadMode", value: "mlock" }], mlock],
    ["direct I/O", [{ key: "llm.load.loadMode", value: "dio" }], { tryDirectIO: true }],
    [
      "the options of servers without loadMode",
      olderServerFields,
      { tryMmap: true, keepModelInMemory: true, tryDirectIO: false },
    ],
    [
      "the load mode over legacy options",
      [...olderServerFields, { key: "llm.load.loadMode", value: "mlock" }],
      mlock,
    ],
    ["nothing when the server reports neither", [], {}],
  ])("reports %s", (_case, fields, expected) => {
    const { tryMmap, keepModelInMemory, tryDirectIO } = kvConfigToLLMLoadModelConfig(
      { fields },
      { useDefaultsForMissingKeys: true },
    );
    expect({ tryMmap, keepModelInMemory, tryDirectIO }).toEqual(expected);
  });
});

// Privilege filtering must retain unrelated fields verbatim, even outside the selected engine schema.
describe("privileged field metadata", () => {
  const schematics = new KVConfigSchematicsBuilder(kvValueTypesLibrary)
    .scope("test", builder =>
      builder
        .field("ordinary", "string", {}, "")
        .field("explicitFalse", "string", { requiresPrivilegedWrite: false }, "")
        .field("startupHook", "string", { requiresPrivilegedWrite: true }, ""),
    )
    .build();

  it("classifies full keys and survives schema serialization", () => {
    const restored = KVConfigSchematics.deserialize(
      kvValueTypesLibrary,
      serializedKVConfigSchematicsSchema.parse(JSON.parse(JSON.stringify(schematics.serialize()))),
    );
    for (const schema of [schematics, restored, restored.scoped("test")]) {
      expect(requiresPrivilegedConfigWrite("test.startupHook", schema)).toBe(true);
      for (const key of ["test.ordinary", "test.explicitFalse", "unknown", "startupHook"]) {
        expect(requiresPrivilegedConfigWrite(key, schema)).toBe(false);
      }
    }
  });

  it("filters only marked keys, preserving unknown fields, duplicates, order, and values", () => {
    const config = {
      fields: [
        { key: "custom.unknown", value: { nested: [1, 2] } },
        { key: "test.startupHook", value: "run" },
        { key: "test.ordinary", value: "first" },
        { key: "test.ordinary", value: "second" },
        { key: "test.startupHook", value: "" },
        { key: "custom.unknown", value: null },
      ],
    };
    expect(filterKVConfig(config, key => !requiresPrivilegedConfigWrite(key, schematics))).toEqual({
      fields: [config.fields[0], config.fields[2], config.fields[3], config.fields[5]],
    });
  });

  it("classifies production fields independently of the active engine", () => {
    const restored = KVConfigSchematics.deserialize(
      kvValueTypesLibrary,
      globalConfigSchematics.serialize(),
    );
    for (const key of ["llm.load.engineConfigFileContents", "llm.load.engineCwd"]) {
      expect(llmLlamaLoadConfigSchematics.hasFullKey(key)).toBe(false);
      expect(requiresPrivilegedConfigWrite(key)).toBe(true);
      expect(requiresPrivilegedConfigWrite(key, restored)).toBe(true);
    }
    expect(requiresPrivilegedConfigWrite("llm.load.contextLength")).toBe(false);
    expect(requiresPrivilegedConfigWrite("custom.unknown")).toBe(false);
  });
});

describe("KVConfig", () => {
  describe("union", () => {
    it("should work with root level schematics", () => {
      const schematics1 = new KVConfigSchematicsBuilder(kvValueTypesLibrary)
        .field("a", "numeric", {}, 0)
        .build();
      const schematics2 = new KVConfigSchematicsBuilder(kvValueTypesLibrary)
        .field("b", "numeric", {}, 0)
        .build();
      const union = schematics1.union(schematics2);
      const kvConfig = makeKVConfigFromFields([kvConfigField("a", 1), kvConfigField("b", 2)]);
      const parsed = union.parse(kvConfig);
      expect(parsed.get("a")).toBe(1);
      expect(parsed.get("b")).toBe(2);
    });
    it("should work with nested level schematics", () => {
      const schematics1 = new KVConfigSchematicsBuilder(kvValueTypesLibrary)
        .scope("nested", builder => builder.field("a", "numeric", {}, 0))
        .build();
      const schematics2 = new KVConfigSchematicsBuilder(kvValueTypesLibrary)
        .field("b", "numeric", {}, 0)
        .build();
      const union = schematics1.union(schematics2);
      const kvConfig = makeKVConfigFromFields([
        kvConfigField("nested.a", 1),
        kvConfigField("b", 2),
      ]);
      const parsed = union.parse(kvConfig);
      expect(parsed.get("nested.a")).toBe(1);
      expect(parsed.get("b")).toBe(2);
    });
    it("should work with scoped schematics", () => {
      const schematics1 = new KVConfigSchematicsBuilder(kvValueTypesLibrary)
        .scope("nested", builder => builder.field("a", "numeric", {}, 0))
        .build();
      const schematics2 = new KVConfigSchematicsBuilder(kvValueTypesLibrary)
        .field("b", "numeric", {}, 0)
        .build();
      const union = schematics1.scoped("nested").union(schematics2);
      const kvConfig = makeKVConfigFromFields([
        kvConfigField("nested.a", 1),
        kvConfigField("b", 2),
      ]);
      const parsed = union.parse(kvConfig);
      expect(parsed.get("a")).toBe(1);
      expect(parsed.get("b")).toBe(2);
    });
  });
});

describe("yuzu config", () => {
  it("preserves reasoning controls through engine filtering without retaining unsupported settings", () => {
    const predictionConfig = llmPredictionConfigToKVConfig({
      reasoningBudget: 1024,
      minPSampling: 0.1,
    });
    const filteredPrediction = kvConfigToLLMPredictionConfig(
      llmYuzuPredictionConfigSchematics.filterConfig(predictionConfig),
    );
    expect(filteredPrediction.reasoningBudget).toBe(1024);
    expect(filteredPrediction.minPSampling).toBeUndefined();

    const reasoningBudgetMessage = "\n\nI have to answer now.\n</think>";
    const loadConfig = llmLoadModelConfigToKVConfig({
      reasoningBudgetMessage,
      speculativeDraftMtp: true,
    });
    expect(
      kvConfigToLLMLoadModelConfig(llmYuzuLoadConfigSchematics.filterConfig(loadConfig), {
        modelFormat: "yuzu",
      }),
    ).toEqual({ reasoningBudgetMessage });
  });

  it("accepts 1–8 parallel sessions while retaining the default of 4", () => {
    const schema = llmYuzuLoadConfigSchematics.getSchemaForKey("numParallelSessions");
    for (const value of [1, 4, 5, 8]) {
      expect(schema.safeParse(value).success).toBe(true);
    }
    for (const value of [0, 9, 4.5]) {
      expect(schema.safeParse(value).success).toBe(false);
    }
    expect(
      llmYuzuLoadConfigSchematics.access(makeKVConfigFromFields([]), "numParallelSessions"),
    ).toBe(4);
  });

  it.each([-2, 501, 20.5, NaN, Infinity])("rejects top-k %p", value => {
    expect(() =>
      llmYuzuPredictionConfigSchematics.buildPartialConfig({ topKSampling: value }),
    ).toThrow();
  });
  it.each([-1, 0, 1, 20, 33, 40, 500])("round trips common top-k %p", topKSampling => {
    const config = llmYuzuPredictionConfigSchematics.buildPartialConfig({ topKSampling });
    const converted = kvConfigToLLMPredictionConfig(config);
    expect(converted.topKSampling).toBe(topKSampling);
    expect(
      llmYuzuPredictionConfigSchematics.parseToMap(llmPredictionConfigToKVConfig(converted)),
    ).toEqual(llmYuzuPredictionConfigSchematics.parseToMap(config));
  });
  it.each([-0.1, 2.01, NaN, Infinity])("rejects temperature %p", value => {
    expect(() =>
      llmYuzuPredictionConfigSchematics.buildPartialConfig({ temperature: value }),
    ).toThrow();
  });
  it.each([0, 1, 2])("accepts temperature %p", value => {
    expect(
      llmYuzuPredictionConfigSchematics.getSchemaForKey("temperature").safeParse(value).success,
    ).toBe(true);
  });
  it.each([0, -0.1, 1.01, Number.MIN_VALUE, NaN, Infinity])("rejects top-p %p", value => {
    expect(() =>
      llmYuzuPredictionConfigSchematics.buildPartialConfig({
        topPSampling: { checked: true, value },
      }),
    ).toThrow();
  });
  it.each([2 ** -149, 0.95, 1])("accepts top-p %p", value => {
    expect(
      llmYuzuPredictionConfigSchematics
        .getSchemaForKey("topPSampling")
        .safeParse({ checked: true, value }).success,
    ).toBe(true);
  });

  it("round trips supported overrides without enabling deferred samplers", () => {
    const config = llmYuzuPredictionConfigSchematics.buildPartialConfig({
      "temperature": 0,
      "topKSampling": 32,
      "topPSampling": { checked: false, value: 0.95 },
      "maxPredictedTokens": { checked: true, value: 128 },
      "reasoning.enableThinking": false,
      "stopStrings": ["STOP"],
      "structured": { type: "json", jsonSchema: { type: "object" } },
    });
    const converted = kvConfigToLLMPredictionConfig(config);
    expect(converted).toMatchObject({
      topPSampling: false,
      maxTokens: 128,
      enableThinking: false,
      stopStrings: ["STOP"],
      structured: { type: "json", jsonSchema: { type: "object" } },
    });
    expect(converted.minPSampling).toBeUndefined();
    expect(converted.repeatPenalty).toBeUndefined();
    expect(
      llmYuzuPredictionConfigSchematics.parseToMap(llmPredictionConfigToKVConfig(converted)),
    ).toEqual(llmYuzuPredictionConfigSchematics.parseToMap(config));
  });

  it("retains prediction seed through schematic filtering", () => {
    const config = globalConfigSchematics.buildPartialConfig({
      "llm.prediction.seed": { checked: true, value: 42 },
      "llm.prediction.minPSampling": { checked: true, value: 0.1 },
    });
    const filtered = llmYuzuPredictionConfigSchematics.filterConfig(config);
    expect(filtered.fields).toEqual([
      { key: "llm.prediction.seed", value: { checked: true, value: 42 } },
    ]);
    expect(llmYuzuPredictionConfigSchematics.parse(filtered).get("seed")).toEqual({
      checked: true,
      value: 42,
    });
  });

  it.each([false, true])(
    "does not infer manual Yuzu loading from context with defaults=%p",
    useDefaultsForMissingKeys => {
      const config = llmLoadSchematics.buildPartialConfig({
        "contextLength": 8192,
        "llama.autoFit": true,
        "speculativeDecoding.draftMtp": true,
      });
      expect(
        kvConfigToLLMLoadModelConfig(config, { modelFormat: "yuzu", useDefaultsForMissingKeys }),
      ).toEqual(
        useDefaultsForMissingKeys
          ? { autoFit: true, maxParallelPredictions: 4, reasoningBudgetMessage: "" }
          : { contextLength: 8192 },
      );
    },
  );

  it("omits absent yuzu config in partial readback and materializes defaults when requested", () => {
    const emptyConfig = makeKVConfigFromFields([]);
    expect(kvConfigToLLMLoadModelConfig(emptyConfig, { modelFormat: "yuzu" })).toEqual({});
    expect(
      kvConfigToLLMLoadModelConfig(emptyConfig, {
        modelFormat: "yuzu",
        useDefaultsForMissingKeys: true,
      }),
    ).toEqual({ autoFit: true, maxParallelPredictions: 4, reasoningBudgetMessage: "" });
  });

  it("filters unrelated preset fields while retaining common top-k", () => {
    const preset = globalConfigSchematics.buildPartialConfig({
      "llm.prediction.topKSampling": 40,
      "llm.prediction.minPSampling": { checked: true, value: 0.05 },
      "llm.prediction.repeatPenalty": { checked: true, value: 1.1 },
      "llm.prediction.speculativeDecoding.draftModel": "owner/drafter",
    });
    const filtered = llmYuzuPredictionConfigSchematics.filterConfig(preset);
    expect(filtered.fields).toEqual([{ key: "llm.prediction.topKSampling", value: 40 }]);
    expect(llmYuzuPredictionConfigSchematics.parse(filtered).get("topKSampling")).toBe(40);
    expect(preset.fields).toHaveLength(4);
  });
});

describe("oMLX config", () => {
  it.each(["llama.presencePenalty", "llama.frequencyPenalty"] as const)(
    "defaults %s to disabled",
    key => {
      expect(llmOmlxPredictionConfigSchematics.access(makeKVConfigFromFields([]), key)).toEqual({
        checked: false,
        value: 0,
      });
    },
  );

  it("filters native MLX load settings and seed while preserving context and concurrency", () => {
    const config = llmLoadModelConfigToKVConfig({
      contextLength: 8192,
      maxParallelPredictions: 2,
      mlxDiskCache: true,
      seed: 7,
    });

    expect(llmOmlxLoadConfigSchematics.filterConfig(config).fields).toEqual([
      { key: "llm.load.numParallelSessions", value: 2 },
      { key: "llm.load.contextLength", value: 8192 },
    ]);
  });

  it("keeps the existing disk cache behavior by default", () => {
    const parsed = llmOmlxLoadConfigSchematics.parse(makeKVConfigFromFields([]));

    expect(parsed.get("omlx.hotCacheOnly")).toBe(false);
    expect(parsed.get("omlx.hotCacheMaxSizeBytes")).toBe(0);
    for (const key of ["hotCacheOnly", "hotCacheMaxSizeBytes"] as const) {
      expect(
        globalConfigSchematics.getValueTypeParamByFullKey(`llm.load.omlx.${key}`).machineDependent,
      ).toBe(true);
    }
    const budgetSchema = llmOmlxLoadConfigSchematics.getSchemaForKey("omlx.hotCacheMaxSizeBytes");
    expect(budgetSchema.safeParse(0).success).toBe(true);
    expect(budgetSchema.safeParse(-1).success).toBe(false);
  });

  it.each([false, true])("preserves a RAM budget with Hot Cache Only set to %s", hotCacheOnly => {
    const budget = 3 * 1024 ** 3;
    const config = llmOmlxLoadConfigSchematics.buildPartialConfig({
      "omlx.hotCacheOnly": hotCacheOnly,
      "omlx.hotCacheMaxSizeBytes": budget,
    });
    const parsed = llmOmlxLoadConfigSchematics.parse(
      llmOmlxLoadConfigSchematics.filterConfig(config),
    );

    expect(parsed.get("omlx.hotCacheOnly")).toBe(hotCacheOnly);
    expect(parsed.get("omlx.hotCacheMaxSizeBytes")).toBe(budget);
  });

  it("preserves prediction overrides while excluding unsupported preset fields", () => {
    const config = llmPredictionConfigToKVConfig({
      temperature: 0,
      topPSampling: false,
      minPSampling: false,
      repeatPenalty: false,
      enableThinking: false,
      reasoningBudget: 0,
      logProbs: 3,
      contextOverflowPolicy: "truncateMiddle",
    });
    const filtered = llmOmlxPredictionConfigSchematics.filterConfig(config);

    expect(kvConfigToLLMPredictionConfig(filtered)).toEqual({
      temperature: 0,
      topPSampling: false,
      minPSampling: false,
      repeatPenalty: false,
      enableThinking: false,
      reasoningBudget: 0,
      raw: filtered,
    });
  });
});

describe("llmPredictionConfig reasoning budget", () => {
  it.each([false, 0, 1024] as const)("round trips %p", reasoningBudget => {
    const kvConfig = llmPredictionConfigToKVConfig({ reasoningBudget });

    expect(kvConfigToLLMPredictionConfig(kvConfig).reasoningBudget).toBe(reasoningBudget);
  });

  it("preserves absence in partial conversion and materializes the unchecked default", () => {
    const emptyConfig = makeKVConfigFromFields([]);

    expect(kvConfigToLLMPredictionConfig(emptyConfig).reasoningBudget).toBeUndefined();
    expect(
      kvConfigToLLMPredictionConfig(emptyConfig, { useDefaultsForMissingKeys: true })
        .reasoningBudget,
    ).toBe(false);
  });

  it("validates nonnegative integers and false", () => {
    expect(llmPredictionConfigInputSchema.safeParse({ reasoningBudget: false }).success).toBe(true);
    expect(llmPredictionConfigInputSchema.safeParse({ reasoningBudget: 0 }).success).toBe(true);
    expect(llmPredictionConfigInputSchema.safeParse({ reasoningBudget: 1024 }).success).toBe(true);
    expect(llmPredictionConfigInputSchema.safeParse({ reasoningBudget: -1 }).success).toBe(false);
    expect(llmPredictionConfigInputSchema.safeParse({ reasoningBudget: 1.5 }).success).toBe(false);
  });
});

describe("llmLoadModelConfig conversion", () => {
  it("serializes GPU settings without derived request metadata", () => {
    const config = llmLoadModelConfigToKVConfig({
      autoFit: false,
      gpu: { splitStrategy: "evenly", disabledGpus: [2] },
    });
    expect(config.fields.map(field => field.key).sort()).toEqual([
      "llm.load.llama.autoFit",
      "llm.load.mlx.autoFit",
      "llm.load.vllm.autoFit",
      "llm.load.yuzu.autoFit",
      "load.gpuSplitConfig",
    ]);
    expect(globalConfigSchematics.hasFullKey("llm.load.gpuPlacementIsExplicit")).toBe(false);
  });

  it("round trips explicit AutoFit for GGUF, MLX, Yuzu, and vLLM", () => {
    const loadConfig = llmLoadModelConfigToKVConfig({ autoFit: true });
    const fieldMap = new Map(loadConfig.fields.map(field => [field.key, field.value]));

    expect(fieldMap.get("llm.load.llama.autoFit")).toBe(true);
    expect(fieldMap.get("llm.load.mlx.autoFit")).toBe(true);
    expect(fieldMap.get("llm.load.yuzu.autoFit")).toBe(true);
    expect(fieldMap.get("llm.load.vllm.autoFit")).toBe(true);
    expect(
      kvConfigToLLMLoadModelConfig(loadConfig, { modelFormat: "torch_safetensors" }).autoFit,
    ).toBe(true);
    expect(kvConfigToLLMLoadModelConfig(loadConfig).autoFit).toBe(true);
    expect(kvConfigToLLMLoadModelConfig(loadConfig, { modelFormat: "safetensors" }).autoFit).toBe(
      true,
    );
    expect(kvConfigToLLMLoadModelConfig(loadConfig, { modelFormat: "yuzu" }).autoFit).toBe(true);
  });

  it("round trips the MoE expert cache without disabling AutoFit", () => {
    const config = llmLoadModelConfigToKVConfig({ moeCacheMiB: 4096 });
    const fieldMap = new Map(config.fields.map(field => [field.key, field.value]));

    expect(fieldMap.get("llm.load.moeCacheMiB")).toBe(4096);
    expect(fieldMap.get("llm.load.llama.autoFit")).toBeUndefined();
    expect(kvConfigToLLMLoadModelConfig(config)).toEqual({ moeCacheMiB: 4096 });
    expect(
      kvConfigToLLMLoadModelConfig(
        llmLoadModelConfigToKVConfig({ autoFit: true, moeCacheMiB: 4096 }),
      ),
    ).toEqual({ autoFit: true, moeCacheMiB: 4096 });
  });

  it("exposes the MoE expert cache only on the MoE schematic", () => {
    expect(llmLlamaMoeLoadConfigSchematics.hasFullKey("llm.load.moeCacheMiB")).toBe(true);
    expect(llmLlamaLoadConfigSchematics.hasFullKey("llm.load.moeCacheMiB")).toBe(false);
  });

  it("disables AutoFit for explicit manual settings", () => {
    const manualLoadConfigs: Array<LLMLoadModelConfig> = [
      { contextLength: 4096 },
      { gpu: { ratio: 0 } },
      { gpu: { numCpuExpertLayersRatio: 0.5 } },
      { gpu: { mainGpu: 0 } },
      { gpu: { splitStrategy: "evenly" } },
      { gpuStrictVramCap: false },
    ];

    for (const manualLoadConfig of manualLoadConfigs) {
      const loadConfig = llmLoadModelConfigToKVConfig(manualLoadConfig);

      expect(globalConfigSchematics.access(loadConfig, "llm.load.llama.autoFit")).toBe(false);
      expect(globalConfigSchematics.access(loadConfig, "llm.load.mlx.autoFit")).toBe(false);
      expect(globalConfigSchematics.access(loadConfig, "llm.load.yuzu.autoFit")).toBe(false);
      expect(globalConfigSchematics.access(loadConfig, "llm.load.vllm.autoFit")).toBe(false);
      expect(kvConfigToLLMLoadModelConfig(loadConfig).autoFit).toBe(false);
      expect(kvConfigToLLMLoadModelConfig(loadConfig, { modelFormat: "safetensors" }).autoFit).toBe(
        false,
      );
      expect(kvConfigToLLMLoadModelConfig(loadConfig, { modelFormat: "yuzu" }).autoFit).toBe(false);
    }
  });

  it.each([true, false])("round trips vLLM AutoFit=%s without exposing stale context", autoFit => {
    const config = llmVllmLoadConfigSchematics.buildPartialConfig({
      "vllm.autoFit": autoFit,
      "contextLength": 8192,
    });
    const converted = kvConfigToLLMLoadModelConfig(config, { modelFormat: "torch_safetensors" });
    expect(converted).toEqual(
      autoFit ? { autoFit: true } : { autoFit: false, contextLength: 8192 },
    );
    expect(
      llmVllmLoadConfigSchematics.access(llmLoadModelConfigToKVConfig(converted), "vllm.autoFit"),
    ).toBe(autoFit);
  });

  it("keeps materialized vLLM AutoFit defaults valid public load configs", () => {
    const config = llmVllmLoadConfigSchematics.buildPartialConfig({
      "load.gpuSplitConfig": {
        strategy: "evenly",
        disabledGpus: [1],
        priority: [],
        customRatio: [],
      },
    });
    const converted = kvConfigToLLMLoadModelConfig(config, {
      modelFormat: "torch_safetensors",
      useDefaultsForMissingKeys: true,
    });
    expect(converted.autoFit).toBe(true);
    expect(converted.contextLength).toBeUndefined();
    expect(converted.gpu).toEqual({ disabledGpus: [1] });
    expect(llmLoadModelConfigSchema.safeParse(converted).success).toBe(true);
    expect(
      llmVllmLoadConfigSchematics.getValueTypeParamByFullKey("llm.load.vllm.autoFit"),
    ).toMatchObject({ machineDependent: true });
  });

  it.each([false, true])(
    "omits manual placement from vLLM AutoFit readback (defaults=%s)",
    useDefaultsForMissingKeys => {
      const config: LLMLoadModelConfig = {
        autoFit: true,
        gpu: { mainGpu: 0, splitStrategy: "favorMainGpu", disabledGpus: [2] },
      };
      const loadConfig = llmLoadModelConfigToKVConfig(config);
      const converted = kvConfigToLLMLoadModelConfig(loadConfig, {
        modelFormat: "torch_safetensors",
        useDefaultsForMissingKeys,
      });
      expect(converted.autoFit).toBe(true);
      expect(converted.gpu).toEqual({ disabledGpus: [2] });
      expect(converted.contextLength).toBeUndefined();
      expect(llmLoadModelConfigSchema.parse(converted)).toEqual(converted);
      const reapplied = llmLoadModelConfigToKVConfig(converted);
      expect(globalConfigSchematics.access(reapplied, "load.gpuSplitConfig")).toEqual({
        strategy: "evenly",
        priority: [],
        disabledGpus: [2],
        customRatio: [],
      });
      expect(globalConfigSchematics.access(reapplied, "llm.load.vllm.autoFit")).toBe(true);

      const llamaConfig = kvConfigToLLMLoadModelConfig(loadConfig, {
        modelFormat: "gguf",
        useDefaultsForMissingKeys,
      });
      expect(llamaConfig.autoFit).toBe(true);
      expect(llamaConfig.gpu?.mainGpu).toBeUndefined();
      expect(llamaConfig.gpu?.splitStrategy).toBeUndefined();
      expect(llamaConfig.gpu?.disabledGpus).toEqual([2]);
      expect(llmLoadModelConfigSchema.parse(llamaConfig)).toEqual(llamaConfig);
    },
  );

  describe.each([false, true])(
    "vLLM GPU strategy readback (defaults=%s)",
    useDefaultsForMissingKeys => {
      it.each([
        { customRatio: [0, 3, 0] },
        { customRatio: [1, 1, 0] },
        { customRatio: [0, 0, 0] },
        { customRatio: [] },
      ])("preserves disabled GPUs from custom AutoFit splits: %j", ({ customRatio }) => {
        const loadConfig = llmVllmLoadConfigSchematics.buildPartialConfig({
          "vllm.autoFit": true,
          "load.gpuSplitConfig": {
            strategy: "custom",
            customRatio,
            disabledGpus: [1],
            priority: [0],
          },
        });
        const converted = kvConfigToLLMLoadModelConfig(loadConfig, {
          modelFormat: "torch_safetensors",
          useDefaultsForMissingKeys,
        });
        expect(converted.autoFit).toBe(true);
        expect(converted.gpu).toEqual({ disabledGpus: [1] });
        expect(llmLoadModelConfigSchema.parse(converted)).toEqual(converted);

        const reapplied = llmLoadModelConfigToKVConfig(converted);
        expect(globalConfigSchematics.accessPartial(reapplied, "load.gpuSplitConfig")).toEqual({
          strategy: "evenly",
          priority: [],
          disabledGpus: [1],
          customRatio: [],
        });
        expect(globalConfigSchematics.accessPartial(reapplied, "llm.load.vllm.autoFit")).toBe(true);
      });

      it.each<NonNullable<LLMLoadModelConfig["gpu"]>>([
        { splitStrategy: "favorMainGpu" },
        { splitStrategy: "favorMainGpu", disabledGpus: [2] },
        { splitStrategy: "evenly" },
        { splitStrategy: "evenly", disabledGpus: [2] },
      ])("omits manual strategy from AutoFit readback: %j", gpu => {
        const loadConfig = llmLoadModelConfigToKVConfig({ autoFit: true, gpu });
        const converted = kvConfigToLLMLoadModelConfig(loadConfig, {
          modelFormat: "torch_safetensors",
          useDefaultsForMissingKeys,
        });
        expect(converted.autoFit).toBe(true);
        expect(converted.gpu).toEqual({ disabledGpus: gpu.disabledGpus ?? [] });
        expect(llmLoadModelConfigSchema.parse(converted)).toEqual(converted);

        const reapplied = llmLoadModelConfigToKVConfig(converted);
        expect(globalConfigSchematics.accessPartial(reapplied, "load.gpuSplitConfig")).toEqual(
          gpu.disabledGpus?.length
            ? { strategy: "evenly", priority: [], disabledGpus: gpu.disabledGpus, customRatio: [] }
            : undefined,
        );
        expect(globalConfigSchematics.accessPartial(reapplied, "llm.load.vllm.autoFit")).toBe(true);
      });
    },
  );

  it("keeps materialized AutoFit configs valid public load configs", () => {
    const convertedConfig = kvConfigToLLMLoadModelConfig(makeKVConfigFromFields([]), {
      useDefaultsForMissingKeys: true,
    });
    const convertedMlxConfig = kvConfigToLLMLoadModelConfig(makeKVConfigFromFields([]), {
      modelFormat: "safetensors",
      useDefaultsForMissingKeys: true,
    });

    expect(convertedConfig.autoFit).toBe(true);
    expect(convertedConfig.contextLength).toBeUndefined();
    expect(convertedConfig.gpuStrictVramCap).toBeUndefined();
    expect(convertedConfig.gpu?.ratio).toBeUndefined();
    expect(llmLoadModelConfigSchema.safeParse(convertedConfig).success).toBe(true);
    expect(convertedMlxConfig.autoFit).toBe(true);
    expect(convertedMlxConfig.contextLength).toBeUndefined();
    expect(llmLoadModelConfigSchema.safeParse(convertedMlxConfig).success).toBe(true);
  });

  it.each(["gguf", "safetensors", "torch_safetensors"] as const)(
    "preserves legacy manual context for %s",
    modelFormat => {
      const legacyConfig = llmLoadSchematics.buildPartialConfig({ contextLength: 4096 });
      const convertedConfig = kvConfigToLLMLoadModelConfig(legacyConfig, {
        modelFormat,
        useDefaultsForMissingKeys: true,
      });

      expect(convertedConfig.autoFit).toBe(false);
      expect(convertedConfig.contextLength).toBe(4096);

      const reappliedFields = new Map(
        llmLoadModelConfigToKVConfig(convertedConfig).fields.map(field => [field.key, field.value]),
      );
      expect(reappliedFields.get("llm.load.contextLength")).toBe(4096);
      expect(reappliedFields.get("llm.load.llama.autoFit")).toBe(false);
      expect(reappliedFields.get("llm.load.mlx.autoFit")).toBe(false);
      expect(reappliedFields.get("llm.load.vllm.autoFit")).toBe(false);
    },
  );

  it("preserves legacy manual evenly GPU placement", () => {
    const legacyConfig = llmLoadSchematics.buildPartialConfig({
      gpuSplitConfig: {
        strategy: "evenly",
        disabledGpus: [],
        priority: [],
        customRatio: [],
      },
    });
    const convertedConfig = kvConfigToLLMLoadModelConfig(legacyConfig, {
      useDefaultsForMissingKeys: true,
    });

    expect(convertedConfig.autoFit).toBe(false);
    expect(convertedConfig.gpu?.splitStrategy).toBe("evenly");

    const reappliedConfig = kvConfigToLLMLoadModelConfig(
      llmLoadModelConfigToKVConfig(convertedConfig),
    );
    expect(reappliedConfig.autoFit).toBe(false);
    expect(reappliedConfig.gpu?.splitStrategy).toBe("evenly");
  });

  it("preserves inherited AutoFit when GPU filtering round trips", () => {
    const config = { gpu: { disabledGpus: [1] } };
    const loadConfig = llmLoadModelConfigToKVConfig(config);
    const fieldKeys = loadConfig.fields.map(field => field.key);

    expect(fieldKeys).not.toContain("llm.load.llama.autoFit");
    expect(fieldKeys).not.toContain("llm.load.mlx.autoFit");
    expect(fieldKeys).not.toContain("llm.load.vllm.autoFit");

    for (const modelFormat of ["gguf", "torch_safetensors"] as const) {
      const roundTrippedConfig = kvConfigToLLMLoadModelConfig(loadConfig, { modelFormat });
      expect(roundTrippedConfig).toEqual(config);

      const reappliedFieldKeys = llmLoadModelConfigToKVConfig(roundTrippedConfig).fields.map(
        field => field.key,
      );
      expect(reappliedFieldKeys).not.toContain("llm.load.llama.autoFit");
      expect(reappliedFieldKeys).not.toContain("llm.load.mlx.autoFit");
      expect(reappliedFieldKeys).not.toContain("llm.load.vllm.autoFit");
    }
  });

  it.each([{ gpu: {} }, { gpu: { disabledGpus: [] } }] as Array<LLMLoadModelConfig>)(
    "does not serialize empty GPU setting %j as manual placement",
    config => {
      const loadConfig = llmLoadModelConfigToKVConfig(config);
      const fieldKeys = loadConfig.fields.map(field => field.key);

      expect(fieldKeys).not.toContain("llm.load.gpuSplitConfig");
      expect(fieldKeys).not.toContain("llm.load.llama.autoFit");
      expect(fieldKeys).not.toContain("llm.load.mlx.autoFit");
      expect(kvConfigToLLMLoadModelConfig(loadConfig)).toEqual({});
    },
  );

  it("round trips llama.cpp argument overrides", () => {
    const llamaCppArgumentsOverride = {
      enabled: true,
      disabledParameters: ["--batch-size"],
      overrideParameters: [
        { key: "--threads", value: "8" },
        { key: "--no-context-shift", value: "" },
      ],
      excludeAllConfig: false,
    };
    const loadConfig = llmLoadModelConfigToKVConfig({ llamaCppArgumentsOverride });

    expect(globalConfigSchematics.access(loadConfig, "llm.load.llama.argumentsOverride")).toEqual(
      llamaCppArgumentsOverride,
    );
    expect(kvConfigToLLMLoadModelConfig(loadConfig).llamaCppArgumentsOverride).toEqual(
      llamaCppArgumentsOverride,
    );
  });

  it("preserves absence and materializes the disabled llama.cpp argument default", () => {
    const emptyConfig = makeKVConfigFromFields([]);

    expect(kvConfigToLLMLoadModelConfig(emptyConfig).llamaCppArgumentsOverride).toBeUndefined();
    expect(
      kvConfigToLLMLoadModelConfig(emptyConfig, { useDefaultsForMissingKeys: true })
        .llamaCppArgumentsOverride,
    ).toEqual({
      enabled: false,
      disabledParameters: [],
      overrideParameters: [],
      excludeAllConfig: false,
    });
  });

  it("does not expose llama.cpp argument overrides for MLX", () => {
    const loadConfig = llmLoadModelConfigToKVConfig({
      llamaCppArgumentsOverride: {
        enabled: true,
        disabledParameters: [],
        overrideParameters: [{ key: "--threads", value: "8" }],
        excludeAllConfig: true,
      },
    });

    expect(
      kvConfigToLLMLoadModelConfig(loadConfig, {
        modelFormat: "safetensors",
        useDefaultsForMissingKeys: true,
      }).llamaCppArgumentsOverride,
    ).toBeUndefined();
  });

  it("round trips load-time prompt template config", () => {
    const promptTemplate = {
      type: "jinja" as const,
      jinjaPromptTemplate: {
        template: "{% for message in messages %}{{ message.content }}{% endfor %}",
      },
    };
    const loadConfig = llmLoadModelConfigToKVConfig({
      promptTemplate,
    });

    const roundTrippedConfig = kvConfigToLLMLoadModelConfig(loadConfig);

    expect(roundTrippedConfig.promptTemplate).toEqual(promptTemplate);
  });

  it("round trips public vLLM load config for Torch SafeTensors", () => {
    const config: LLMLoadModelConfig = {
      contextLength: 4096,
      maxParallelPredictions: 256,
      seed: 42,
      promptTemplate: {
        type: "jinja",
        jinjaPromptTemplate: { template: "{{ messages }}" },
      },
    };

    const convertedConfig = kvConfigToLLMLoadModelConfig(llmLoadModelConfigToKVConfig(config), {
      modelFormat: "torch_safetensors",
    });

    expect(convertedConfig).toEqual({ ...config, autoFit: false });
  });

  it.each([false, true])("preserves a single-GPU custom vLLM split (defaults=%s)", defaults => {
    const rawConfig = llmLoadSchematics.buildPartialConfig({
      gpuSplitConfig: {
        strategy: "custom",
        customRatio: [0, 3, 0],
        disabledGpus: [1],
        priority: [0],
      },
    });

    const publicConfig = kvConfigToLLMLoadModelConfig(rawConfig, {
      modelFormat: "torch_safetensors",
      useDefaultsForMissingKeys: defaults,
    });
    expect(publicConfig.autoFit).toBe(false);
    expect(publicConfig.gpu).toEqual({
      splitStrategy: "favorMainGpu",
      mainGpu: 1,
    });

    const reappliedConfig = llmLoadModelConfigToKVConfig(publicConfig);
    expect(globalConfigSchematics.access(reappliedConfig, "load.gpuSplitConfig")).toEqual({
      strategy: "priorityOrder",
      customRatio: [],
      disabledGpus: [],
      priority: [1],
    });
  });

  it.each([false, true])("skips disabled GPUs in vLLM priority order (defaults=%s)", defaults => {
    const rawConfig = llmLoadSchematics.buildPartialConfig({
      gpuSplitConfig: {
        strategy: "priorityOrder",
        customRatio: [],
        disabledGpus: [2],
        priority: [2, 0],
      },
    });

    const publicConfig = kvConfigToLLMLoadModelConfig(rawConfig, {
      modelFormat: "torch_safetensors",
      useDefaultsForMissingKeys: defaults,
    });
    expect(publicConfig.autoFit).toBe(false);
    expect(publicConfig.gpu).toEqual({
      splitStrategy: "favorMainGpu",
      disabledGpus: [2],
      mainGpu: 0,
    });

    const reappliedConfig = llmLoadModelConfigToKVConfig(publicConfig);
    expect(globalConfigSchematics.access(reappliedConfig, "load.gpuSplitConfig")).toEqual({
      strategy: "priorityOrder",
      customRatio: [],
      disabledGpus: [2],
      priority: [0],
    });
  });

  it("omits custom vLLM splits that the public config cannot represent", () => {
    const rawConfig = llmLoadSchematics.buildPartialConfig({
      gpuSplitConfig: {
        strategy: "custom",
        customRatio: [1, 1],
        disabledGpus: [],
        priority: [],
      },
    });

    const publicConfig = kvConfigToLLMLoadModelConfig(rawConfig, {
      modelFormat: "torch_safetensors",
    });
    expect(publicConfig.gpu).toBeUndefined();
  });

  it("keeps absent load-time prompt template absent even with load defaults", () => {
    const emptyConfig = makeKVConfigFromFields([]);

    const partialConfig = kvConfigToLLMLoadModelConfig(emptyConfig);
    const defaultedConfig = kvConfigToLLMLoadModelConfig(emptyConfig, {
      useDefaultsForMissingKeys: true,
    });

    expect(partialConfig.promptTemplate).toBeUndefined();
    expect(defaultedConfig.promptTemplate).toBeUndefined();
  });

  it("keeps absent raw load-time prompt template absent even with a concrete schema default", () => {
    const emptyConfig = makeKVConfigFromFields([]);
    const defaultedConfig = kvConfigToLLMLoadModelConfig(emptyConfig, {
      useDefaultsForMissingKeys: true,
    });

    expect(defaultedConfig.promptTemplate).toBeUndefined();
    expect(globalConfigSchematics.access(emptyConfig, "llm.load.promptTemplate")).toEqual(
      defaultLlmLoadPromptTemplate,
    );
  });

  it("round trips a reasoning budget message", () => {
    const loadConfig = llmLoadModelConfigToKVConfig({
      reasoningBudgetMessage: "I should answer now.",
    });

    expect(kvConfigToLLMLoadModelConfig(loadConfig).reasoningBudgetMessage).toBe(
      "I should answer now.",
    );
  });

  it("preserves absent reasoning budget message in partial conversion", () => {
    const convertedConfig = kvConfigToLLMLoadModelConfig(makeKVConfigFromFields([]));

    expect(convertedConfig.reasoningBudgetMessage).toBeUndefined();
  });

  it("materializes the empty reasoning budget message default", () => {
    const convertedConfig = kvConfigToLLMLoadModelConfig(makeKVConfigFromFields([]), {
      useDefaultsForMissingKeys: true,
    });

    expect(convertedConfig.reasoningBudgetMessage).toBe("");
  });

  it("does not report the llama reasoning budget message for MLX", () => {
    const loadConfig = llmLoadModelConfigToKVConfig({
      reasoningBudgetMessage: "I should answer now.",
    });
    const convertedConfig = kvConfigToLLMLoadModelConfig(loadConfig, {
      modelFormat: "safetensors",
      useDefaultsForMissingKeys: true,
    });

    expect(convertedConfig.reasoningBudgetMessage).toBeUndefined();
  });

  it("preserves unspecified speculative decoding load config", () => {
    const loadConfig = llmLoadModelConfigToKVConfig({});

    const roundTrippedConfig = kvConfigToLLMLoadModelConfig(loadConfig);
    const fieldKeys = loadConfig.fields.map(field => field.key);

    expect(roundTrippedConfig.speculativeDraftMtp).toBeUndefined();
    expect(roundTrippedConfig.speculativeDraftSimple).toBeUndefined();
    expect(roundTrippedConfig.speculativeDraftModel).toBeUndefined();
    expect(roundTrippedConfig.speculativeDraftMaxTokens).toBeUndefined();
    expect(roundTrippedConfig.speculativeDraftMinTokens).toBeUndefined();
    expect(roundTrippedConfig.speculativeDraftMinContinueProbability).toBeUndefined();
    expect(fieldKeys).not.toContain("llm.load.speculativeDecoding.draftDflashSidecar");
    expect(fieldKeys).not.toContain("llm.load.speculativeDecoding.draftDspark");
    expect(fieldKeys).not.toContain("llm.load.speculativeDecoding.draftDsparkSidecar");
    expect(fieldKeys).not.toContain("llm.load.speculativeDecoding.draftMtpSidecar");
    expect(fieldKeys).not.toContain("llm.load.speculativeDecoding.draftNgramSimple");
  });

  it("adds internal speculative decoding fields as boolean defaults", () => {
    const emptyConfig = makeKVConfigFromFields([]);
    const loadConfig = llmLoadSchematics.buildPartialConfig({
      "speculativeDecoding.draftDflashSidecar": true,
      "speculativeDecoding.draftDspark": true,
      "speculativeDecoding.draftDsparkSidecar": true,
      "speculativeDecoding.draftMtpSidecar": true,
      "speculativeDecoding.draftNgramSimple": true,
    });

    expect(llmLoadSchematics.access(emptyConfig, "speculativeDecoding.draftDflashSidecar")).toBe(
      false,
    );
    expect(llmLoadSchematics.access(emptyConfig, "speculativeDecoding.draftDspark")).toBe(false);
    expect(llmLoadSchematics.access(emptyConfig, "speculativeDecoding.draftDsparkSidecar")).toBe(
      false,
    );
    expect(llmLoadSchematics.access(emptyConfig, "speculativeDecoding.draftMtpSidecar")).toBe(
      false,
    );
    expect(llmLoadSchematics.access(emptyConfig, "speculativeDecoding.draftNgramSimple")).toBe(
      false,
    );
    expect(llmLoadSchematics.access(loadConfig, "speculativeDecoding.draftDflashSidecar")).toBe(
      true,
    );
    expect(llmLoadSchematics.access(loadConfig, "speculativeDecoding.draftDspark")).toBe(true);
    expect(llmLoadSchematics.access(loadConfig, "speculativeDecoding.draftDsparkSidecar")).toBe(
      true,
    );
    expect(llmLoadSchematics.access(loadConfig, "speculativeDecoding.draftMtpSidecar")).toBe(true);
    expect(llmLoadSchematics.access(loadConfig, "speculativeDecoding.draftNgramSimple")).toBe(true);
  });

  it("defaults and validates ngramSimple size fields", () => {
    const emptyConfig = makeKVConfigFromFields([]);
    expect(llmLoadSchematics.access(emptyConfig, "speculativeDecoding.ngramSimpleSizeN")).toBe(12);
    expect(llmLoadSchematics.access(emptyConfig, "speculativeDecoding.ngramSimpleSizeM")).toBe(48);

    for (const key of [
      "speculativeDecoding.ngramSimpleSizeN",
      "speculativeDecoding.ngramSimpleSizeM",
    ] as const) {
      expect(llmLoadSchematics.getSchemaForKey(key).safeParse(4).success).toBe(true);
      expect(llmLoadSchematics.getSchemaForKey(key).safeParse(0).success).toBe(false);
      expect(llmLoadSchematics.getSchemaForKey(key).safeParse(1.5).success).toBe(false);
    }
  });

  it("rejects non-boolean internal speculative decoding field values", () => {
    for (const key of [
      "speculativeDecoding.draftDflashSidecar",
      "speculativeDecoding.draftDspark",
      "speculativeDecoding.draftDsparkSidecar",
      "speculativeDecoding.draftMtpSidecar",
      "speculativeDecoding.draftNgramSimple",
    ] as const) {
      expect(llmLoadSchematics.getSchemaForKey(key).safeParse("true").success).toBe(false);
      expect(llmLoadSchematics.getSchemaForKey(key).safeParse(1).success).toBe(false);
    }
  });

  it("does not expose internal speculative decoding fields through public conversion", () => {
    const loadConfig = globalConfigSchematics.scoped("llm.load").buildPartialConfig({
      "speculativeDecoding.draftDflashSidecar": true,
      "speculativeDecoding.draftDspark": true,
      "speculativeDecoding.draftDsparkSidecar": true,
      "speculativeDecoding.draftMtpSidecar": true,
      "speculativeDecoding.draftNgramSimple": true,
    });

    const convertedConfig = kvConfigToLLMLoadModelConfig(loadConfig, {
      useDefaultsForMissingKeys: true,
    }) as Record<string, unknown>;

    expect(convertedConfig.speculativeDraftDflash).toBeUndefined();
    expect(convertedConfig.speculativeDraftDspark).toBeUndefined();
    expect(convertedConfig.speculativeDraftMtpAssistant).toBeUndefined();
    expect(convertedConfig.speculativeDraftNgramSimple).toBeUndefined();
  });

  it("clears internal speculative decoding fields for explicit public selectors", () => {
    const loadConfig = llmLoadModelConfigToKVConfig({
      speculativeDraftSimple: true,
      speculativeDraftModel: "publisher/draft-model",
    });
    const fieldMap = new Map(loadConfig.fields.map(field => [field.key, field.value]));

    expect(fieldMap.get("llm.load.speculativeDecoding.draftDflashSidecar")).toBe(false);
    expect(fieldMap.get("llm.load.speculativeDecoding.draftDspark")).toBe(false);
    expect(fieldMap.get("llm.load.speculativeDecoding.draftDsparkSidecar")).toBe(false);
    expect(fieldMap.get("llm.load.speculativeDecoding.draftMtpSidecar")).toBe(false);
    expect(fieldMap.get("llm.load.speculativeDecoding.draftNgramSimple")).toBe(false);
  });

  it("round trips explicit Draft MTP off", () => {
    const loadConfig = llmLoadModelConfigToKVConfig({
      speculativeDraftMtp: false,
    });

    const roundTrippedConfig = kvConfigToLLMLoadModelConfig(loadConfig);

    expect(roundTrippedConfig.speculativeDraftMtp).toBe(false);
  });

  it("round trips Draft MTP through the vLLM load schema", () => {
    const loadConfig = llmLoadModelConfigToKVConfig({
      speculativeDraftMtp: true,
      speculativeDraftMaxTokens: 3,
    });

    const roundTrippedConfig = kvConfigToLLMLoadModelConfig(loadConfig, {
      modelFormat: "torch_safetensors",
    });

    expect(roundTrippedConfig.speculativeDraftMtp).toBe(true);
    expect(roundTrippedConfig.speculativeDraftMaxTokens).toBe(3);
  });

  it("round trips Draft MTP load-time speculative decoding", () => {
    const loadConfig = llmLoadModelConfigToKVConfig({
      speculativeDraftMtp: true,
      speculativeDraftMaxTokens: 2,
      speculativeDraftMinTokens: 0,
    });

    const roundTrippedConfig = kvConfigToLLMLoadModelConfig(loadConfig);

    expect(roundTrippedConfig.speculativeDraftMtp).toBe(true);
    expect(roundTrippedConfig.speculativeDraftMaxTokens).toBe(2);
    expect(roundTrippedConfig.speculativeDraftMinTokens).toBe(0);
  });

  it("round trips Draft Model load-time speculative decoding", () => {
    const loadConfig = llmLoadModelConfigToKVConfig({
      speculativeDraftMtp: false,
      speculativeDraftSimple: true,
      speculativeDraftModel: "publisher/draft-model",
      speculativeDraftMaxTokens: 16,
      speculativeDraftMinTokens: 0,
      speculativeDraftMinContinueProbability: 0.75,
    });

    const roundTrippedConfig = kvConfigToLLMLoadModelConfig(loadConfig);

    expect(roundTrippedConfig.speculativeDraftMtp).toBe(false);
    expect(roundTrippedConfig.speculativeDraftSimple).toBe(true);
    expect(roundTrippedConfig.speculativeDraftModel).toBe("publisher/draft-model");
    expect(roundTrippedConfig.speculativeDraftMaxTokens).toBe(16);
    expect(roundTrippedConfig.speculativeDraftMinTokens).toBe(0);
    expect(roundTrippedConfig.speculativeDraftMinContinueProbability).toBe(0.75);
  });

  it("keeps undefined and false Draft MTP distinct", () => {
    const unspecifiedLoadConfig = llmLoadModelConfigToKVConfig({});
    const disabledLoadConfig = llmLoadModelConfigToKVConfig({
      speculativeDraftMtp: false,
    });

    const unspecifiedRoundTrip = kvConfigToLLMLoadModelConfig(unspecifiedLoadConfig);
    const disabledRoundTrip = kvConfigToLLMLoadModelConfig(disabledLoadConfig);

    expect(unspecifiedRoundTrip.speculativeDraftMtp).toBeUndefined();
    expect(disabledRoundTrip.speculativeDraftMtp).toBe(false);
  });

  it("uses shared draft tuning defaults when defaults are requested", () => {
    const loadConfig = globalConfigSchematics.scoped("llm.load").buildPartialConfig({
      "speculativeDecoding.draftMtp": true,
    });

    const convertedConfig = kvConfigToLLMLoadModelConfig(loadConfig, {
      useDefaultsForMissingKeys: true,
    });

    expect(convertedConfig.speculativeDraftMtp).toBe(true);
    expect(convertedConfig.speculativeDraftSimple).toBe(false);
    expect(convertedConfig.speculativeDraftModel).toBe("");
    expect(convertedConfig.speculativeDraftMaxTokens).toBe(3);
    expect(convertedConfig.speculativeDraftMinTokens).toBe(0);
    expect(convertedConfig.speculativeDraftMinContinueProbability).toBe(0);
  });

  it("materializes empty default Draft Model when defaults are requested", () => {
    const convertedConfig = kvConfigToLLMLoadModelConfig(makeKVConfigFromFields([]), {
      useDefaultsForMissingKeys: true,
    });

    expect(convertedConfig.speculativeDraftMtp).toBe(false);
    expect(convertedConfig.speculativeDraftSimple).toBe(false);
    expect(convertedConfig.speculativeDraftModel).toBe("");
  });

  it("normalizes inert materialized Draft Model resources for public round trips", () => {
    const loadConfig = globalConfigSchematics.scoped("llm.load").buildPartialConfig({
      "speculativeDecoding.draftMtp": false,
      "speculativeDecoding.draftSimple": false,
      "speculativeDecoding.draftModel": "publisher/stale-draft-model",
    });

    const convertedConfig = kvConfigToLLMLoadModelConfig(loadConfig, {
      useDefaultsForMissingKeys: true,
    });

    expect(convertedConfig.speculativeDraftMtp).toBe(false);
    expect(convertedConfig.speculativeDraftSimple).toBe(false);
    expect(convertedConfig.speculativeDraftModel).toBe("");
    expect(llmLoadModelConfigSchema.safeParse(convertedConfig).success).toBe(true);
  });

  it("preserves materialized Draft Model resources when Draft Simple is active", () => {
    const loadConfig = globalConfigSchematics.scoped("llm.load").buildPartialConfig({
      "speculativeDecoding.draftMtp": false,
      "speculativeDecoding.draftSimple": true,
      "speculativeDecoding.draftModel": "publisher/draft-model",
    });

    const convertedConfig = kvConfigToLLMLoadModelConfig(loadConfig, {
      useDefaultsForMissingKeys: true,
    });

    expect(convertedConfig.speculativeDraftMtp).toBe(false);
    expect(convertedConfig.speculativeDraftSimple).toBe(true);
    expect(convertedConfig.speculativeDraftModel).toBe("publisher/draft-model");
    expect(llmLoadModelConfigSchema.safeParse(convertedConfig).success).toBe(true);
  });

  it("preserves an explicitly empty Draft Model from KV config", () => {
    const loadConfig = globalConfigSchematics.scoped("llm.load").buildPartialConfig({
      "speculativeDecoding.draftModel": "",
    });

    const convertedConfig = kvConfigToLLMLoadModelConfig(loadConfig);

    expect(convertedConfig.speculativeDraftModel).toBe("");
  });

  it("preserves orphan draft tuning fields without enabling speculative decoding", () => {
    const loadConfig = globalConfigSchematics.scoped("llm.load").buildPartialConfig({
      "speculativeDecoding.draftMaxTokens": 8,
      "speculativeDecoding.draftMinTokens": 2,
      "speculativeDecoding.draftMinContinueProbability": 0.5,
    });

    const convertedConfig = kvConfigToLLMLoadModelConfig(loadConfig);

    expect(convertedConfig.speculativeDraftMtp).toBeUndefined();
    expect(convertedConfig.speculativeDraftSimple).toBeUndefined();
    expect(convertedConfig.speculativeDraftModel).toBeUndefined();
    expect(convertedConfig.speculativeDraftMaxTokens).toBe(8);
    expect(convertedConfig.speculativeDraftMinTokens).toBe(2);
    expect(convertedConfig.speculativeDraftMinContinueProbability).toBe(0.5);
  });

  it("ignores beta Draft MTP token limit keys", () => {
    const loadConfig = makeKVConfigFromFields([
      kvConfigField("llm.load.llama.speculativeDecoding.draftMtpMaxTokens", 8),
      kvConfigField("llm.load.llama.speculativeDecoding.draftMtpMinTokens", 2),
    ]);

    const convertedConfig = kvConfigToLLMLoadModelConfig(loadConfig);

    expect(convertedConfig.speculativeDraftMaxTokens).toBeUndefined();
    expect(convertedConfig.speculativeDraftMinTokens).toBeUndefined();
  });

  it("writes only V2 shared draft token limits", () => {
    const loadConfig = llmLoadModelConfigToKVConfig({
      speculativeDraftMaxTokens: 8,
      speculativeDraftMinTokens: 2,
    });

    const fieldKeys = loadConfig.fields.map(field => field.key);

    expect(fieldKeys).toContain("llm.load.speculativeDecoding.draftMaxTokens");
    expect(fieldKeys).toContain("llm.load.speculativeDecoding.draftMinTokens");
    expect(fieldKeys).not.toContain("llm.load.llama.speculativeDecoding.draftMtpMaxTokens");
    expect(fieldKeys).not.toContain("llm.load.llama.speculativeDecoding.draftMtpMinTokens");
  });

  it("rejects invalid V2 flat speculative decoding values", () => {
    expect(
      llmLoadModelConfigSchema.safeParse({
        speculativeDraftModel: "publisher/draft-model",
      }).success,
    ).toBe(false);

    expect(
      llmLoadModelConfigSchema.safeParse({
        speculativeDraftSimple: true,
        speculativeDraftModel: "",
      }).success,
    ).toBe(false);

    expect(
      llmLoadModelConfigSchema.safeParse({
        speculativeDraftSimple: true,
        speculativeDraftModel: "publisher/draft-model",
        speculativeDraftMaxTokens: 1,
        speculativeDraftMinTokens: 2,
      }).success,
    ).toBe(false);

    expect(
      llmLoadModelConfigSchema.safeParse({
        speculativeDraftSimple: true,
        speculativeDraftModel: "publisher/draft-model",
        speculativeDraftMinContinueProbability: 1.5,
      }).success,
    ).toBe(false);

    expect(
      llmLoadModelConfigSchema.safeParse({
        speculativeDraftMtp: true,
        speculativeDraftSimple: true,
        speculativeDraftModel: "publisher/draft-model",
      }).success,
    ).toBe(false);
  });

  it("round trips llama physical batch size", () => {
    const loadConfig = llmLoadModelConfigToKVConfig({
      evalBatchSize: 512,
      physicalBatchSize: 256,
    });

    const roundTrippedConfig = kvConfigToLLMLoadModelConfig(loadConfig);

    expect(roundTrippedConfig.evalBatchSize).toBe(512);
    expect(roundTrippedConfig.physicalBatchSize).toBe(256);
  });

  it("round trips llama context checkpoints", () => {
    const loadConfig = llmLoadModelConfigToKVConfig({
      contextCheckpoints: 0,
    });

    const roundTrippedConfig = kvConfigToLLMLoadModelConfig(loadConfig);

    expect(roundTrippedConfig.contextCheckpoints).toBe(0);
  });

  it("does not expose llama physical batch size for MLX load configs", () => {
    const loadConfig = llmLoadModelConfigToKVConfig({
      physicalBatchSize: 256,
    });

    const roundTrippedConfig = kvConfigToLLMLoadModelConfig(loadConfig, {
      modelFormat: "safetensors",
    });

    expect(roundTrippedConfig.physicalBatchSize).toBeUndefined();
  });
});

describe("globalConfigSchematics", () => {
  it("accepts load-time Jinja prompt template", () => {
    const promptTemplate = {
      type: "jinja" as const,
      jinjaPromptTemplate: {
        template: "{% for message in messages %}{{ message.content }}{% endfor %}",
      },
    };
    const loadConfig = llmLoadSchematics.buildPartialConfig({
      promptTemplate,
    });

    expect(globalConfigSchematics.access(loadConfig, "llm.load.promptTemplate")).toEqual(
      promptTemplate,
    );
  });

  it("rejects undefined as a load-time prompt template stored value", () => {
    expect(llmLoadSchematics.getSchemaForKey("promptTemplate").safeParse(undefined).success).toBe(
      false,
    );
  });

  it("materializes the concrete load-time prompt template schema default", () => {
    const fullConfig = llmLoadSchematics.buildFullConfig({});

    expect(llmLoadSchematics.access(fullConfig, "promptTemplate")).toEqual(
      defaultLlmLoadPromptTemplate,
    );
  });

  it("omits undefined prompt template values from partial load configs", () => {
    const partialConfig = llmLoadSchematics.buildPartialConfig({
      promptTemplate: undefined,
    });

    expect(partialConfig.fields.some(field => field.key === "llm.load.promptTemplate")).toBe(false);
  });

  it("serializes load-time prompt template schema default as concrete Jinja", () => {
    const serializedSchematics = llmLoadSchematics.serialize();
    const promptTemplateField = serializedSchematics.fields.find(
      field => field.fullKey === "llm.load.promptTemplate",
    );

    expect(promptTemplateField?.defaultValue).toEqual(defaultLlmLoadPromptTemplate);
    expect(promptTemplateField?.typeParams.isExperimental).toBeUndefined();
    expect(() => serializedKVConfigSchematicsSchema.parse(serializedSchematics)).not.toThrow();

    const deserializedSchematics = KVConfigSchematics.deserialize(
      kvValueTypesLibrary,
      serializedSchematics,
    );
    const emptyConfig = makeKVConfigFromFields([]);

    expect(deserializedSchematics.obtainField("promptTemplate").defaultValue).toEqual(
      defaultLlmLoadPromptTemplate,
    );
    expect(deserializedSchematics.access(emptyConfig, "promptTemplate")).toEqual(
      defaultLlmLoadPromptTemplate,
    );
    expect(deserializedSchematics.accessPartial(emptyConfig, "promptTemplate")).toBeUndefined();
  });

  it("keeps concrete load-time prompt template defaults serializable", () => {
    const promptTemplate = {
      type: "jinja" as const,
      jinjaPromptTemplate: {
        template: "{% for message in messages %}{{ message.content }}{% endfor %}",
      },
    };
    const schematics = new KVConfigSchematicsBuilder(kvValueTypesLibrary)
      .field("promptTemplate", "llmLoadPromptTemplate", {}, promptTemplate)
      .build();
    const serializedSchematics = schematics.serialize();

    expect(serializedSchematics.fields[0]?.defaultValue).toEqual(promptTemplate);
    expect(() => serializedKVConfigSchematicsSchema.parse(serializedSchematics)).not.toThrow();

    const deserializedSchematics = KVConfigSchematics.deserialize(
      kvValueTypesLibrary,
      serializedSchematics,
    );

    expect(deserializedSchematics.access(makeKVConfigFromFields([]), "promptTemplate")).toEqual(
      promptTemplate,
    );
  });

  it("does not expose null as a public load-time prompt template value", () => {
    expect(() =>
      llmLoadModelConfigSchema.parse({
        promptTemplate: null,
      }),
    ).toThrow();
  });

  it("includes load-time prompt template in llama load schematics but not MLX load schematics", () => {
    expect(llmLlamaLoadConfigSchematics.obtainField("promptTemplate").fullKey).toBe(
      "llm.load.promptTemplate",
    );
    expect(() => llmMlxLoadConfigSchematics.obtainField("promptTemplate")).toThrow(
      "Cannot access key promptTemplate",
    );
  });

  it("exposes the vLLM load-time controls needed to configure a single-GPU process", () => {
    expect(Array.from(llmVllmLoadConfigSchematics.fullKeys())).toEqual(
      expect.arrayContaining([
        "llm.load.contextLength",
        "llm.load.numParallelSessions",
        "llm.load.seed",
        "llm.load.promptTemplate",
        "llm.load.vllm.gpuMemoryUtilization",
        "llm.load.vllm.reasoningParser",
        "llm.load.vllm.toolCallParser",
        "llm.load.speculativeDecoding.draftMtp",
        "llm.load.speculativeDecoding.draftDspark",
        "llm.load.speculativeDecoding.draftMaxTokens",
        "load.gpuSplitConfig",
      ]),
    );
    expect(
      llmVllmLoadConfigSchematics.hasFullKey("llm.load.speculativeDecoding.draftMinTokens"),
    ).toBe(false);
    expect(
      llmVllmLoadConfigSchematics.hasFullKey(
        "llm.load.speculativeDecoding.draftMinContinueProbability",
      ),
    ).toBe(false);
  });

  it("exposes only the approved vLLM prediction controls", () => {
    const config = llmVllmPredictionConfigSchematics.buildPartialConfig({
      "temperature": 0.63,
      "topKSampling": 17,
      "topPSampling": { checked: true, value: 0.88 },
      "minPSampling": { checked: true, value: 0.07 },
      "repeatPenalty": { checked: true, value: 1.04 },
      "reasoning.budgetTokens": { checked: true, value: 768 },
      "llama.presencePenalty": { checked: true, value: 0.2 },
    });

    expect(llmVllmPredictionConfigSchematics.access(config, "temperature")).toBe(0.63);
    expect(llmVllmPredictionConfigSchematics.access(config, "topKSampling")).toBe(17);
    expect(llmVllmPredictionConfigSchematics.access(config, "reasoning.budgetTokens")).toEqual({
      checked: true,
      value: 768,
    });
    expect(Array.from(llmVllmPredictionConfigSchematics.fullKeys())).toEqual(
      expect.arrayContaining([
        "llm.prediction.maxPredictedTokens",
        "llm.prediction.stopStrings",
        "llm.prediction.structured",
        "llm.prediction.tools",
        "llm.prediction.toolChoice",
        "llm.prediction.reasoning.enableThinking",
        "llm.prediction.logProbs",
        "llm.prediction.llama.frequencyPenalty",
        "llm.prediction.llama.logitBias",
      ]),
    );
    expect(
      llmVllmPredictionConfigSchematics.hasFullKey("llm.prediction.contextOverflowPolicy"),
    ).toBe(false);
    expect(llmVllmPredictionConfigSchematics.hasFullKey("llm.prediction.promptTemplate")).toBe(
      false,
    );
    expect(llmVllmPredictionConfigSchematics.hasFullKey("llm.prediction.reasoning.parsing")).toBe(
      false,
    );
    expect(
      llmVllmPredictionConfigSchematics.hasFullKey("llm.prediction.speculativeDecoding.draftModel"),
    ).toBe(false);
    expect(
      llmVllmPredictionConfigSchematics.hasFullKey(
        "llm.prediction.vision.userMaxImageDimensionPixels",
      ),
    ).toBe(false);
  });

  it("defines internal vLLM load fields with bounded GPU memory utilization", () => {
    const config = llmVllmLoadConfigSchematics.buildPartialConfig({
      "vllm.gpuMemoryUtilization": 0.73,
      "vllm.reasoningParser": "deepseek_r1",
      "vllm.toolCallParser": "hermes",
    });

    expect(llmVllmLoadConfigSchematics.access(config, "vllm.gpuMemoryUtilization")).toBe(0.73);
    expect(llmVllmLoadConfigSchematics.access(config, "vllm.reasoningParser")).toBe("deepseek_r1");
    expect(llmVllmLoadConfigSchematics.access(config, "vllm.toolCallParser")).toBe("hermes");
    expect(llmVllmLoadConfigSchematics.obtainField("vllm.gpuMemoryUtilization").fullKey).toBe(
      "llm.load.vllm.gpuMemoryUtilization",
    );

    const gpuMemoryUtilizationSchema = llmVllmLoadConfigSchematics.getSchemaForKey(
      "vllm.gpuMemoryUtilization",
    );
    expect(gpuMemoryUtilizationSchema.safeParse(0).success).toBe(true);
    expect(gpuMemoryUtilizationSchema.safeParse(1).success).toBe(true);
    expect(gpuMemoryUtilizationSchema.safeParse(-0.01).success).toBe(false);
    expect(gpuMemoryUtilizationSchema.safeParse(1.01).success).toBe(false);

    const emptyConfig = makeKVConfigFromFields([]);
    expect(llmVllmLoadConfigSchematics.access(emptyConfig, "vllm.gpuMemoryUtilization")).toBe(0.92);
    expect(llmVllmLoadConfigSchematics.access(emptyConfig, "vllm.reasoningParser")).toBe("");
    expect(llmVllmLoadConfigSchematics.access(emptyConfig, "vllm.toolCallParser")).toBe("");
  });

  it("exposes MLX AutoFit through public load config", () => {
    const emptyConfig = makeKVConfigFromFields([]);
    const disabledAutoFitConfig = llmMlxLoadConfigSchematics.buildPartialConfig({
      "mlx.autoFit": false,
    });

    expect(globalConfigSchematics.access(emptyConfig, "llm.load.mlx.autoFit")).toBe(true);
    expect(llmMlxLoadConfigSchematics.obtainField("mlx.autoFit").fullKey).toBe(
      "llm.load.mlx.autoFit",
    );
    expect(llmMlxLoadConfigSchematics.access(disabledAutoFitConfig, "mlx.autoFit")).toBe(false);
    expect(
      kvConfigToLLMLoadModelConfig(disabledAutoFitConfig, { modelFormat: "safetensors" }),
    ).toMatchObject({ autoFit: false });
  });

  it("marks MLX prompt disk caching as machine-dependent and preserves explicit overrides", () => {
    const emptyConfig = makeKVConfigFromFields([]);
    const disabledDiskCacheConfig = llmLoadModelConfigToKVConfig({ mlxDiskCache: false });

    expect(
      globalConfigSchematics.getValueTypeParamByFullKey("llm.load.mlx.diskCache").machineDependent,
    ).toBe(true);
    expect(globalConfigSchematics.access(emptyConfig, "llm.load.mlx.diskCache")).toBe(true);
    expect(llmMlxLoadConfigSchematics.access(disabledDiskCacheConfig, "mlx.diskCache")).toBe(false);
    expect(
      kvConfigToLLMLoadModelConfig(disabledDiskCacheConfig, { modelFormat: "safetensors" }),
    ).toMatchObject({ mlxDiskCache: false });
  });

  it("uses 2048 as the default llama eval batch size", () => {
    const emptyConfig = makeKVConfigFromFields([]);

    expect(globalConfigSchematics.access(emptyConfig, "llm.load.llama.evalBatchSize")).toBe(2048);
    expect(globalConfigSchematics.access(emptyConfig, "embedding.load.llama.evalBatchSize")).toBe(
      2048,
    );
  });

  it("uses 32 as the default llama context checkpoints", () => {
    const emptyConfig = makeKVConfigFromFields([]);

    expect(globalConfigSchematics.access(emptyConfig, "llm.load.llama.contextCheckpoints")).toBe(
      32,
    );
    expect(llmLlamaLoadConfigSchematics.obtainField("llama.contextCheckpoints").fullKey).toBe(
      "llm.load.llama.contextCheckpoints",
    );
  });

  it("makes speculative decoding draft-token settings depend on a draft model", () => {
    const dependentConfigKeys = [
      "llm.prediction.speculativeDecoding.minDraftLengthToConsider",
      "llm.prediction.speculativeDecoding.numReuseTokens",
      "llm.prediction.speculativeDecoding.minContinueDraftingProbability",
      "llm.prediction.speculativeDecoding.maxTokensToDraft",
      "llm.prediction.speculativeDecoding.numDraftTokensExact",
    ];

    for (const configKey of dependentConfigKeys) {
      expect(globalConfigSchematics.getValueTypeParamByFullKey(configKey).dependencies).toEqual([
        {
          key: "llm.prediction.speculativeDecoding.draftModel",
          condition: { type: "notEquals", value: "" },
        },
      ]);
    }
  });

  describe("effectiveEquals", () => {
    it("should work with temperature", () => {
      expect(globalConfigSchematics.fieldEffectiveEquals("llm.prediction.temperature", 0, 0)).toBe(
        true,
      );
      expect(globalConfigSchematics.fieldEffectiveEquals("llm.prediction.temperature", 0, 1)).toBe(
        false,
      );
    });
    it("should work with repeat penalty", () => {
      expect(
        globalConfigSchematics.fieldEffectiveEquals(
          "llm.prediction.repeatPenalty",
          { checked: true, value: 0 },
          { checked: true, value: 0 },
        ),
      ).toBe(true);
      expect(
        globalConfigSchematics.fieldEffectiveEquals(
          "llm.prediction.repeatPenalty",
          { checked: true, value: 0 },
          { checked: true, value: 1 },
        ),
      ).toBe(false);
      expect(
        globalConfigSchematics.fieldEffectiveEquals(
          "llm.prediction.repeatPenalty",
          { checked: true, value: 0 },
          { checked: false, value: 0 },
        ),
      ).toBe(false);
      expect(
        globalConfigSchematics.fieldEffectiveEquals(
          "llm.prediction.repeatPenalty",
          { checked: false, value: 0 },
          { checked: false, value: 1 },
        ),
      ).toBe(true);
    });
    it("should work with presence penalty", () => {
      expect(
        globalConfigSchematics.fieldEffectiveEquals(
          "llm.prediction.llama.presencePenalty",
          { checked: true, value: 0 },
          { checked: true, value: 0 },
        ),
      ).toBe(true);
      expect(
        globalConfigSchematics.fieldEffectiveEquals(
          "llm.prediction.llama.presencePenalty",
          { checked: true, value: 0 },
          { checked: true, value: 1 },
        ),
      ).toBe(false);
      expect(
        globalConfigSchematics.fieldEffectiveEquals(
          "llm.prediction.llama.presencePenalty",
          { checked: true, value: 0 },
          { checked: false, value: 0 },
        ),
      ).toBe(false);
      expect(
        globalConfigSchematics.fieldEffectiveEquals(
          "llm.prediction.llama.presencePenalty",
          { checked: false, value: 0 },
          { checked: false, value: 1 },
        ),
      ).toBe(true);
    });
  });
  describe("stringify", () => {
    it("formats select display names without changing stored values or unlabeled options", () => {
      const modelValue = "provider/model-v2";
      const modelLabel = "Provider Model With A Long Display Name";
      const rawOption = "q4_k_m";
      const schematics = new KVConfigSchematicsBuilder(kvValueTypesLibrary)
        .field(
          "model",
          "select",
          { options: [{ value: modelValue, displayName: modelLabel }, rawOption] },
          modelValue,
        )
        .build();
      for (const [value, displayName] of [
        [modelValue, modelLabel],
        [rawOption, rawOption],
      ]) {
        const config = schematics.buildPartialConfig({ model: value });
        expect(schematics.stringifyField("model", value)).toBe(displayName);
        expect(schematics.access(config, "model")).toBe(value);
      }
    });

    it("should work with temperature", () => {
      expect(globalConfigSchematics.stringifyField("llm.prediction.temperature", 0)).toBe("0.00");
      expect(globalConfigSchematics.stringifyField("llm.prediction.temperature", 0.5)).toBe("0.50");
    });
    it("should work with repeat penalty", () => {
      expect(
        globalConfigSchematics.stringifyField("llm.prediction.repeatPenalty", {
          checked: true,
          value: 0,
        }),
      ).toBe("0.00");
      expect(
        globalConfigSchematics.stringifyField("llm.prediction.repeatPenalty", {
          checked: true,
          value: 0.5,
        }),
      ).toBe("0.50");
      expect(
        globalConfigSchematics.stringifyField("llm.prediction.repeatPenalty", {
          checked: false,
          value: 0.5,
        }),
      ).toBe("OFF");

      const translateFn = jest.fn(() => "TEST");
      expect(
        globalConfigSchematics.stringifyField(
          "llm.prediction.repeatPenalty",
          {
            checked: false,
            value: 0.5,
          },
          {
            t: translateFn,
          },
        ),
      ).toBe("TEST");
      expect(translateFn).toHaveBeenCalledTimes(1);
      expect(translateFn).toHaveBeenCalledWith("config:customInputs.checkboxNumeric.off", "OFF");
    });
    it("should work with presence penalty", () => {
      expect(
        globalConfigSchematics.stringifyField("llm.prediction.llama.presencePenalty", {
          checked: true,
          value: 0,
        }),
      ).toBe("0.00");
      expect(
        globalConfigSchematics.stringifyField("llm.prediction.llama.presencePenalty", {
          checked: true,
          value: 0.5,
        }),
      ).toBe("0.50");
      expect(
        globalConfigSchematics.stringifyField("llm.prediction.llama.presencePenalty", {
          checked: false,
          value: 0.5,
        }),
      ).toBe("OFF");

      const translateFn = jest.fn(() => "TEST");
      expect(
        globalConfigSchematics.stringifyField(
          "llm.prediction.llama.presencePenalty",
          {
            checked: false,
            value: 0.5,
          },
          {
            t: translateFn,
          },
        ),
      ).toBe("TEST");
      expect(translateFn).toHaveBeenCalledTimes(1);
      expect(translateFn).toHaveBeenCalledWith("config:customInputs.checkboxNumeric.off", "OFF");
    });
  });
});
