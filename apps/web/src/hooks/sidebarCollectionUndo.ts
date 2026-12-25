import { msg } from "gt-react";

/** What the undo notice says after a change to the sidebar's groups. */
export const SIDEBAR_UNDO_SUMMARY = {
  SidebarMoved: () => msg("Sidebar updated"),
  GroupDeleted: () => msg("Group deleted"),
};

/** What is announced once that change is undone. */
export const SIDEBAR_UNDONE = {
  SidebarMoved: () => msg("Move undone"),
  GroupDeleted: () => msg("Group restored"),
};
