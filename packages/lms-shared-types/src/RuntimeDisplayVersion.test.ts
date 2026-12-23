import { runtimeEngineInfoSchema, type RuntimeEngineInfo } from "./RuntimeEngine.js";
import {
  downloadableRuntimeExtensionInfoSchema,
  type DownloadableRuntimeExtensionInfo,
} from "./RuntimeExtension.js";
import {
  runtimeHardwareSurveyEngineSchema,
  type RuntimeHardwareSurveyEngine,
} from "./RuntimeHardwareSurvey.js";

const baseEngineInfo: RuntimeEngineInfo = {
  name: "vllm-linux-x86_64-nvidia-cuda130-avx2",
  version: "0.16.0",
  engine: "vllm",
  platform: "linux",
  cpu: { architecture: "x86_64" },
  supportedModelFormatNames: ["MLX"],
};

const baseDownloadableEngine: DownloadableRuntimeExtensionInfo = {
  type: "engine",
  name: "vllm-linux-x86_64-nvidia-cuda130-avx2",
  version: "0.16.0",
  package: "vllm",
  platform: "linux",
  cpu: { architecture: "x86_64" },
  supportedModelFormatNames: ["MLX"],
  localVersions: ["0.15.0"],
};

const baseDownloadableFramework: DownloadableRuntimeExtensionInfo = {
  type: "framework",
  name: "cuda-linux-x86_64",
  version: "1.0.0",
  package: "cuda",
  platform: "linux",
  cpu: { architecture: "x86_64" },
  localVersions: [],
};

const baseSurveyEngine: RuntimeHardwareSurveyEngine = {
  name: "llama.cpp-mac-arm64-apple-metal-advsimd",
  version: "1.2.3",
  engine: "llama.cpp",
  platform: "darwin",
  compatibility: { status: "compatible" },
  supportedModelFormatNames: ["GGUF"],
  hardwareSurvey: {
    gpuSurveyResult: {
      result: { code: "success", message: "" },
      gpuInfo: [],
    },
    cpuSurveyResult: {
      result: { code: "success", message: "" },
    },
  },
  memoryInfo: {
    ramCapacity: 16,
    vramCapacity: 8,
    totalMemory: 16,
  },
};

describe("optional displayVersion on runtime schemas", () => {
  it("parses RuntimeEngineInfo with and without displayVersion", () => {
    const withoutDisplay = runtimeEngineInfoSchema.parse(baseEngineInfo);
    expect(withoutDisplay.displayVersion).toBeUndefined();

    const withDisplay = runtimeEngineInfoSchema.parse({
      ...baseEngineInfo,
      displayVersion: "0.33.0+lms.1",
    });
    expect(withDisplay.displayVersion).toBe("0.33.0+lms.1");
    expect(withDisplay.version).toBe("0.16.0");
  });

  it("parses DownloadableRuntimeExtensionInfo engine and framework with and without displayVersion", () => {
    expect(downloadableRuntimeExtensionInfoSchema.parse(baseDownloadableEngine).displayVersion).toBeUndefined();
    expect(
      downloadableRuntimeExtensionInfoSchema.parse({
        ...baseDownloadableEngine,
        displayVersion: "0.33.0+lms.1",
      }).displayVersion,
    ).toBe("0.33.0+lms.1");

    expect(
      downloadableRuntimeExtensionInfoSchema.parse(baseDownloadableFramework).displayVersion,
    ).toBeUndefined();
    expect(
      downloadableRuntimeExtensionInfoSchema.parse({
        ...baseDownloadableFramework,
        displayVersion: "13.0+lms.1",
      }).displayVersion,
    ).toBe("13.0+lms.1");
  });

  it("parses RuntimeHardwareSurveyEngine with and without displayVersion", () => {
    expect(runtimeHardwareSurveyEngineSchema.parse(baseSurveyEngine).displayVersion).toBeUndefined();
    expect(
      runtimeHardwareSurveyEngineSchema.parse({
        ...baseSurveyEngine,
        displayVersion: "b13489+lms.1",
      }).displayVersion,
    ).toBe("b13489+lms.1");
  });
});
