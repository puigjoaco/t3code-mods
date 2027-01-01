import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import type * as Semaphore from "effect/Semaphore";

import type * as Electron from "electron";

import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopWindow from "./DesktopWindow.ts";
import { linuxTrayIconRegistered } from "./LinuxTrayHost.ts";

const { logWarning } = makeComponentLogger("desktop-tray");

interface TrayIcon {
  readonly exists: () => boolean;
  /** Turns `closeToTray` off when it cannot make the icon. */
  readonly create: Effect.Effect<void>;
  readonly destroy: Effect.Effect<void>;
  readonly mutex: Semaphore.Semaphore;
}

interface MainWindow {
  readonly isVisible: Effect.Effect<boolean>;
  readonly reveal: Effect.Effect<void>;
}

/** The icon's part in each step of hiding and showing the main window. */
export function trayWhileHiddenSteps(
  icon: TrayIcon,
  main: MainWindow,
  closeToTray: Ref.Ref<boolean>,
  iconListed: Effect.Effect<boolean>,
) {
  let needed = false;
  const create = Effect.suspend(() => {
    needed = true;
    return icon.create;
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        needed = false;
      }),
    ),
  );

  return {
    /** True when the icon waits for the window to close, which already leads to the tray. */
    postponed: Effect.suspend(() =>
      needed ? Effect.succeed(false) : Ref.set(closeToTray, true).pipe(Effect.as(true)),
    ),
    /** Linux runs this before hiding the window, and hides it only if `closeToTray` is still on. */
    beforeHide: Effect.gen(function* () {
      if (!(yield* Ref.get(closeToTray))) return;
      yield* create;
      if (!icon.exists()) return;
      const listed = yield* iconListed.pipe(
        Effect.repeat({ until: (found) => found, schedule: Schedule.spaced("50 millis") }),
        Effect.timeoutOption("5 seconds"),
      );
      if (Option.isSome(listed)) return;
      yield* Ref.set(closeToTray, false);
      yield* icon.destroy;
      yield* logWarning("the tray never listed the icon; closing the window quits");
    }).pipe(
      icon.mutex.withPermits(1),
      Effect.catchCause((cause) =>
        Ref.set(closeToTray, false).pipe(
          Effect.andThen(logWarning("failed to show the tray icon", { cause })),
        ),
      ),
      Effect.withSpan("desktop.tray.beforeHide"),
    ),
    /** Windows hides the window without running `beforeHide`. */
    afterHide: Effect.gen(function* () {
      if (icon.exists() || !(yield* Ref.get(closeToTray)) || (yield* main.isVisible)) return;
      yield* create;
      if (!icon.exists()) yield* main.reveal;
    }).pipe(
      icon.mutex.withPermits(1),
      Effect.catchCause((cause) => logWarning("failed to keep the window in the tray", { cause })),
      Effect.withSpan("desktop.tray.afterHide"),
    ),
    afterShow: Effect.gen(function* () {
      if (icon.exists() && (yield* main.isVisible)) yield* icon.destroy;
    }).pipe(
      icon.mutex.withPermits(1),
      Effect.catchCause((cause) => logWarning("failed to remove the tray icon", { cause })),
      // The click that opens the window runs inside the icon, which must outlive it.
      Effect.delay("1 millis"),
      Effect.withSpan("desktop.tray.afterShow"),
    ),
  };
}

export type TrayWhileHidden = ReturnType<typeof trayWhileHiddenSteps>;

/** Keeps the tray icon only while the main window is hidden. */
export const makeTrayWhileHidden = Effect.fnUntraced(function* (icon: TrayIcon) {
  const state = yield* DesktopState.DesktopState;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());

  const steps = trayWhileHiddenSteps(
    icon,
    {
      isVisible: electronWindow.main.pipe(
        Effect.map((main) => Option.isSome(main) && main.value.isVisible()),
      ),
      reveal: desktopWindow.activate.pipe(Effect.orDie),
    },
    state.closeToTray,
    linuxTrayIconRegistered,
  );
  const afterHide = Effect.gen(function* () {
    if (!(yield* Ref.get(state.quitting))) yield* steps.afterHide;
  });
  yield* electronApp.on(
    "browser-window-created",
    (_event: Electron.Event, window: Electron.BrowserWindow) => {
      window.on("hide", () => void runFork(afterHide));
      window.on("show", () => void runFork(steps.afterShow));
    },
  );
  return steps;
});
