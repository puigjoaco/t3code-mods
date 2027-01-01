# What this build adds

This fork follows T3 Code and adds the features on this page. Everything else works as the other
pages describe.

## Sidebar: folders, groups, and Activity

In this build, this section replaces
the **Boring sidebar** note in
[Find and organize work](./thread-sidebar.md#find-and-organize-work).

Turn on **Settings → General → Boring sidebar (group by project)** on web, desktop, or mobile to put active
threads in a folder for each project. Pinned projects come first. A project with no active
threads has no folder unless it is pinned or you pick it in the project filter. An archived
project's folder comes last and shows only while it has active threads. On web and desktop, click a folder to open or
close it. Drag a folder by its name to reorder it within its section. Pinned folders stay above
unpinned folders, and archived folders stay last. The first reorder switches
**Settings → General → Project order** to **Manual** on that client. In Manual order, a new
project's folder appears above the other unpinned folders, which keep their order. A closed folder shows
how many threads it holds, and a dot when one of them needs you. Use the pen button on a
folder, or right-click it, to start a thread in that project.
Drag a thread within its folder to change its order. Threads keep the active list's saved order,
so sending a message or a finished turn does not move them, and a new thread starts at the top of
its folder. Pinned threads stay above the folders, and Snoozed and Settled stay below them. On
web and desktop, drop a thread on another project's folder to open **Move to project…** with that
project chosen; other drags in this mode only mention a thread in the composer. On mobile, active
thread reordering is disabled. Each device keeps its own choice.

On web and desktop, **Activity** above the folders lists individual threads from all
selected projects, newest first. A running thread waits in **Working** in this pane and
returns when it finishes or needs you. Open a thread from either pane to see the same
conversation. Activity never changes the order of your folders or their threads.
Scroll each pane separately or drag the divider to resize them. Drag it all the way up
for folders only or all the way down for Activity only. Double-click the divider at
the edge to bring back your previous split. With both panes visible, double-click to
reset the split or click **Activity** to fold its list.

On web and desktop, Boring mode also supports **groups** with one level of subgroups. Choose
**New group…**, then drag project folders onto a group or use **Move to group** in a folder's
menu. **Add projects…** also includes projects without active threads. Groups and their order
sync with that server; each device remembers which groups are closed. Pinned projects keep
their group and return there when unpinned; archived projects return when unarchived. Drag a project
over a closed group to open it temporarily. The destination shows the group path and
where the project will go. Drop it on **Remove from group** to take it out, or press
**Escape** to cancel. Deleting a group moves its contents up one level. After moving
projects or groups or deleting a group, **Undo** (`mod+z`) is available for five seconds
if the server layout has not changed. Creating or renaming a group also changes that layout.
When a folder represents projects on several servers, reordering it requires permission
on every server involved in the move.

A closed group counts projects, including subgroups. Select its amber count to open
the first thread awaiting a reply or approval. In **Rail**, the count is on the group's
hover card. Choose **Focus group** from the group menu to see just that group in the
project list. Requests from hidden projects appear next to **Show all projects**.
Select the count to jump to a request, or **Show all projects** to leave focus.
Focus is temporary on this device.

## Idle compaction

With [**Compact idle threads → Before the cache expires**](./providers-claude.md), which sends
`/compact` shortly before Claude's prompt cache expires, settled and snoozed threads compact too.
Settled threads stay settled, and snoozed threads keep their wake time.

## Tray icon

With **Settings → Labs → Keep running in tray**, the icon appears when you close the window and goes
away when you open it again. Choose **Quit** in its menu to close T3 Code and stop its agents.
