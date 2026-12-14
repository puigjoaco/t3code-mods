import { msg, useMessages } from "gt-react";
import type { SidebarCollectionsController } from "../../hooks/useSidebarCollections";
import { sidebarCollectionStyleSchema } from "../../state/sidebarCollections";
import * as Schema from "effect/Schema";
import {
  MenuSub,
  MenuSubTrigger,
  MenuSubPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
} from "../ui/menu";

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
            <span className="flex items-center justify-between gap-2">
              {resolve(msg("Normal"))}
              <MenuRadioItemIndicator />
            </span>
          </MenuRadioItem>
          <MenuRadioItem closeOnClick value="rail">
            <span className="flex items-center justify-between gap-2">
              {resolve(msg("Rail"))}
              <MenuRadioItemIndicator />
            </span>
          </MenuRadioItem>
          <MenuRadioItem closeOnClick value="bracket">
            <span className="flex items-center justify-between gap-2">
              {resolve(msg("Rail with bracket"))}
              <MenuRadioItemIndicator />
            </span>
          </MenuRadioItem>
        </MenuRadioGroup>
      </MenuSubPopup>
    </MenuSub>
  );
}
