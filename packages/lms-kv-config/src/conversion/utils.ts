import {
  type KVConfig,
  type LLMLlamaLoadMode,
  type LLMLoadModelConfig,
} from "@lmstudio/lms-shared-types";

type LegacyLlamaLoadFlags = Pick<
  LLMLoadModelConfig,
  "keepModelInMemory" | "tryMmap" | "tryDirectIO"
>;
const legacyLlamaLoadFlagNames = ["keepModelInMemory", "tryMmap", "tryDirectIO"] as const;

/** The SDK's mmap, mlock, and direct I/O options under their pre-`loadMode` keys. */
export function legacyLlamaLoadModeFields(
  scope: "llm.load" | "decision.load",
  { keepModelInMemory, tryMmap, tryDirectIO }: LegacyLlamaLoadFlags,
): KVConfig {
  return {
    fields: [
      { key: `${scope}.llama.keepModelInMemory`, value: keepModelInMemory },
      { key: `${scope}.llama.tryMmap`, value: tryMmap },
      { key: `${scope}.llama.tryDirectIO`, value: tryDirectIO },
    ].filter(field => field.value !== undefined),
  };
}

/** Reads the `llm.load` fields written by `legacyLlamaLoadModeFields()`. */
export function readLegacyLlamaLoadModeFields(config: KVConfig): LegacyLlamaLoadFlags {
  const flags: LegacyLlamaLoadFlags = {};
  for (const { key, value } of config.fields) {
    const name = legacyLlamaLoadFlagNames.find(name => key === `llm.load.llama.${name}`);
    if (name !== undefined && typeof value === "boolean") {
      flags[name] = value;
    }
  }
  return flags;
}

/** The SDK options that load with `loadMode`. `auto` and `mmap` share options. */
export function legacyFlagsFromLlamaLoadMode(loadMode: LLMLlamaLoadMode): LegacyLlamaLoadFlags {
  if (loadMode === "dio") {
    return { tryDirectIO: true };
  }
  return {
    tryMmap: loadMode !== "none" && loadMode !== "mlock",
    keepModelInMemory: loadMode === "mlock" || loadMode === "mmap+mlock",
    tryDirectIO: false,
  };
}

/**
 * Convert a number that can be false to checkbox numeric value.
 *
 * @param maybeFalseNumber - The value to translate.
 * @param valueWhenUnchecked - The value to use when the checkbox is unchecked.
 */
export function maybeFalseValueToCheckboxValue<TValue>(
  maybeFalseNumber: undefined | TValue | false,
  valueWhenUnchecked: TValue,
): undefined | { checked: boolean; value: TValue } {
  if (maybeFalseNumber === undefined) {
    return undefined;
  }
  if (maybeFalseNumber === false) {
    return { checked: false, value: valueWhenUnchecked };
  }
  return { checked: true, value: maybeFalseNumber };
}

export function maybeFalseValueToValue<TValue>(
  maybeFalseValue: undefined | TValue | false,
  valueWhenFalse: TValue,
): undefined | TValue {
  if (maybeFalseValue === undefined) {
    return undefined;
  }
  if (maybeFalseValue === false) {
    return valueWhenFalse;
  }
  return maybeFalseValue;
}
