import { type KVConfig, type LLMLoadModelConfig } from "@lmstudio/lms-shared-types";

/** The SDK's mmap, mlock, and direct I/O options under their pre-`loadMode` keys. */
export function legacyLlamaLoadModeFields(
  scope: "llm.load" | "decision.load",
  {
    keepModelInMemory,
    tryMmap,
    tryDirectIO,
  }: Pick<LLMLoadModelConfig, "keepModelInMemory" | "tryMmap" | "tryDirectIO">,
): KVConfig {
  return {
    fields: [
      { key: `${scope}.llama.keepModelInMemory`, value: keepModelInMemory },
      { key: `${scope}.llama.tryMmap`, value: tryMmap },
      { key: `${scope}.llama.tryDirectIO`, value: tryDirectIO },
    ].filter(field => field.value !== undefined),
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
