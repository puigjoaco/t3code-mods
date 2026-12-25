import { loadOptionalChunk } from "../lib/chunkReloadGuard";

// The mod's messages, and the upstream ones it words differently, stay out of upstream's catalogs
// because those change daily. modTranslations.test.ts prints what a new message needs. Spanish has
// them all; a message that another language lacks shows in English.
const catalogs = import.meta.glob<Record<string, unknown>>("./mod/*.json", { import: "default" });

/** Lays the mod's catalog over the one `load` returns for the same language. */
export function withModTranslations(load: (locale: string) => Promise<unknown>) {
  return async (locale: string): Promise<unknown> => {
    const loadMod = catalogs[`./mod/${locale}.json`];
    if (!loadMod) return load(locale);
    const [upstream, mod] = await Promise.all([load(locale), loadOptionalChunk(loadMod)]);
    return Object.assign({}, upstream, mod);
  };
}
