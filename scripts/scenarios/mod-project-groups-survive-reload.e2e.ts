/// <reference lib="dom" />
import { expect } from "e2e";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

const FOLDERS = "[data-project-folder]";
const GROUPS = '[data-sidebar-row*="collection"]';
const FOLDER_THREADS = "[data-sidebar-folder-group] [data-thread-item]";
const PROJECTS = ["ferry", "harbor", "lantern"];
const GROUPED_FOLDERS = `[data-sidebar-collection-group] ${FOLDERS}`;

test(
  "Project groups and the order of folders and threads survive a reload",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const ferry = await t3.project("ferry");
    const first = await t3.thread({ project: ferry, title: "Older crossing", messages: ["One"] });
    await t3.thread({ project: ferry, title: "Newer crossing", messages: ["Two"] });
    for (const title of ["harbor", "lantern"])
      await t3.thread({
        project: await t3.project(title),
        title: `Plan ${title}`,
        messages: ["Go"],
      });

    /** Which of these names the visible rows show, in order. An icon can put its initials first. */
    const shown = (selector: string, known: string[]) =>
      browser.evaluate(
        ([css, ...labels]) =>
          [...document.querySelectorAll<HTMLElement>(css!)]
            .filter((row) => row.getClientRects().length > 0)
            .flatMap((row) => labels.filter((label) => row.textContent?.includes(label))),
        [selector, ...known],
      );
    /** Where a row can be pressed: its left end, clear of the buttons that show on hover. */
    const grip = (selector: string, text: string) =>
      browser.evaluate(
        ([css, label]) => {
          const row = [...document.querySelectorAll<HTMLElement>(css!)].find((item) =>
            item.textContent?.includes(label!),
          );
          if (!row) throw new Error(`No row shows ${label}`);
          const { left, top, height } = row.getBoundingClientRect();
          return { x: left + 24, y: top + height / 2 };
        },
        [selector, text],
      );
    /** The list ignores presses for half a second after its rows move, so each one waits for that. */
    const settled = () =>
      browser.evaluate(async () => {
        const tops = () =>
          [...document.querySelectorAll("[data-sidebar-row]")]
            .map((row) => row.getBoundingClientRect().top)
            .join();
        let last = tops();
        for (let since = performance.now(); performance.now() - since < 700;) {
          await new Promise(requestAnimationFrame);
          if (tops() === last) continue;
          last = tops();
          since = performance.now();
        }
        return null;
      });
    const drag = async ([css, text]: [string, string], [targetCss, target]: [string, string]) => {
      await settled();
      const from = await grip(css, text);
      const to = await grip(targetCss, target);
      await browser.mouse.move(from.x, from.y);
      await browser.mouse.down();
      for (let step = 1; step <= 10; step++)
        await browser.mouse.move(from.x, from.y + ((to.y - from.y) * step) / 10);
      await browser.mouse.up();
    };

    /** What the server keeps: each group's name with how many projects it holds. */
    const saved = () =>
      runPromise(
        Effect.gen(function* () {
          const client = yield* rpcClient(T3_HOME, app.baseUrl);
          const { groups, placements } = yield* client["sidebarLayout.get"]({});
          return groups.map(
            ({ id, name }) =>
              `${name} ${placements.filter(({ groupId }) => groupId === id).length}`,
          );
        }).pipe(Effect.scoped),
      );

    await t3.open(first, {
      boringSidebarEnabled: true,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      sidebarProjectSortOrder: "manual",
    });
    const create = screen.getByRole("button", "New group…");
    await create.waitFor({ timeout: 60_000 });
    await settled();
    await create.tap();
    await screen.getByRole("textbox", "Group name").fill("Coast");
    await browser.keyboard.press("Enter");
    await expect.poll(() => shown(GROUPS, ["Coast"])).toEqual(["Coast"]);

    await drag([FOLDERS, "harbor"], [GROUPS, "Coast"]);
    await expect.poll(saved).toEqual(["Coast 1"]);
    await expect.poll(() => shown(GROUPED_FOLDERS, PROJECTS)).toEqual(["harbor"]);

    const loose = () => shown(FOLDERS, ["ferry", "lantern"]);
    const before = await loose();
    await drag([FOLDERS, before[1]!], [FOLDERS, before[0]!]);
    await expect.poll(loose).toEqual(before.toReversed());

    const crossings = () => shown(FOLDER_THREADS, ["Older crossing", "Newer crossing"]);
    await expect.poll(crossings).toEqual(["Newer crossing", "Older crossing"]);
    await drag([FOLDER_THREADS, "Older"], [FOLDER_THREADS, "Newer"]);
    await expect.poll(crossings).toEqual(["Older crossing", "Newer crossing"]);
    await app.screenshot("groups-before-reload");

    // This browser forgets its own order, so what it shows next comes from the server.
    await browser.evaluate(() => {
      localStorage.removeItem("t3code:ui-state:v1");
      return null;
    });
    await t3.open(first);
    await expect.poll(() => shown(GROUPS, ["Coast"])).toEqual(["Coast"]);
    await expect.poll(loose).toEqual(before.toReversed());
    expect(await crossings()).toEqual(["Older crossing", "Newer crossing"]);
    await app.screenshot("groups-after-reload");
    expect(await shown(GROUPED_FOLDERS, PROJECTS)).toEqual(["harbor"]);
  },
);
