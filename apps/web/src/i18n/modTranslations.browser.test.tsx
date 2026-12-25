import { msg, useMessages } from "gt-react";
import { expect, it } from "vite-plus/test";

import { render } from "../../test/render";

function Texts() {
  const m = useMessages();
  return [msg("New group"), msg("Remove from group"), msg("Cancel")].map((text) => m(text)).join();
}

it.each([
  ["es", "Nuevo grupo,Sacar del grupo,Cancelar"],
  // The mod has neither its message nor other words for upstream's in German.
  ["de", "New group,Aus Gruppe entfernen,Abbrechen"],
])("lays the mod's texts over upstream's in %s", async (locale, texts) => {
  await using screen = await render(<Texts />, { locale, router: false });
  expect(screen.container.textContent).toBe(texts);
});
