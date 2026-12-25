import { initializeGT } from "gt-react";

import { loadOptionalChunk } from "../lib/chunkReloadGuard";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";
import { withModTranslations } from "./modTranslations";

// English is the source text, so it never loads a chunk.
async function loadUpstreamTranslations(locale: string): Promise<unknown> {
  if (locale === DEFAULT_LOCALE) return {};
  const module: { default: unknown } = await loadOptionalChunk(
    () => import(`./translations/${locale}.json`),
  );
  return module.default;
}
const loadTranslations = withModTranslations(loadUpstreamTranslations);

initializeGT({
  defaultLocale: DEFAULT_LOCALE,
  locales: [...SUPPORTED_LOCALES],
  loadTranslations,
});
