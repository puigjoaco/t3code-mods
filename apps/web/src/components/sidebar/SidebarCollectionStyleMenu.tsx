import { msg, useMessages } from "gt-react";
import type { SidebarCollectionsController } from "../../hooks/useSidebarCollections";
import { sidebarCollectionStyleSchema } from "../../state/sidebarCollections";
import * as Schema from "effect/Schema";
import { MenuSub, MenuSubTrigger, MenuSubPopup, MenuRadioGroup, MenuRadioItem } from "../ui/menu";

export function SidebarCollectionStyleMenu({
  controller,
}: {
  controller: SidebarCollectionsController;
}) {
  const resolve = useMessages();
  return (
    <MenuSub>
      <MenuSubTrigger>{resolve(msg("Style"))}</MenuSubTrigger>
      <MenuSubPopup>
        <MenuRadioGroup
          value={controller.style}
          onValueChange={(value) => {
            if (Schema.is(sidebarCollectionStyleSchema)(value)) controller.setStyle(value);
          }}
        >
          <MenuRadioItem closeOnClick value="normal">
            {resolve(msg("Normal"))}
          </MenuRadioItem>
          <MenuRadioItem closeOnClick value="rail">
            {resolve(msg("Rail"))}
          </MenuRadioItem>
          <MenuRadioItem closeOnClick value="bracket">
            {resolve(msg("Rail with bracket"))}
          </MenuRadioItem>
        </MenuRadioGroup>
      </MenuSubPopup>
    </MenuSub>
  );
}
