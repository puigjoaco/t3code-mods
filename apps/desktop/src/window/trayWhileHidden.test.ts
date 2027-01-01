import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as TestClock from "effect/testing/TestClock";

import { trayWhileHiddenSteps } from "./trayWhileHidden.ts";

/** A window and a tray that behave like the app's, with the setting turned on. */
const setup = Effect.fnUntraced(function* (input: {
  readonly iconFails?: boolean;
  readonly iconListed?: boolean;
}) {
  const closeToTray = yield* Ref.make(false);
  let icon = false;
  let visible = true;
  const steps: ReturnType<typeof trayWhileHiddenSteps> = trayWhileHiddenSteps(
    {
      exists: () => icon,
      create: Effect.suspend(() => enable),
      destroy: Effect.sync(() => {
        icon = false;
      }),
      mutex: yield* Semaphore.make(1),
    },
    {
      isVisible: Effect.sync(() => visible),
      reveal: Effect.sync(() => {
        visible = true;
      }),
    },
    closeToTray,
    Effect.sync(() => icon && input.iconListed !== false),
  );
  const enable: Effect.Effect<void> = Effect.gen(function* () {
    if (icon || (yield* steps.postponed)) return;
    icon = input.iconFails !== true;
    yield* Ref.set(closeToTray, icon);
  });
  yield* enable;

  const after = Effect.fnUntraced(function* (step: Effect.Effect<void>, millis: number) {
    const fiber = yield* Effect.forkChild(step);
    yield* TestClock.adjust(millis);
    yield* Fiber.join(fiber);
  });
  return {
    now: Effect.gen(function* () {
      return { icon, visible, closeToTray: yield* Ref.get(closeToTray) };
    }),
    closeOnLinux: Effect.gen(function* () {
      yield* after(steps.beforeHide, 6_000);
      if (!(yield* Ref.get(closeToTray))) return;
      visible = false;
      yield* steps.afterHide;
    }),
    closeOnWindows: Effect.suspend(() => {
      visible = false;
      return steps.afterHide;
    }),
    open: Effect.suspend(() => {
      visible = true;
      return after(steps.afterShow, 1);
    }),
  };
});

describe("trayWhileHiddenSteps", () => {
  it.effect.each(["closeOnLinux", "closeOnWindows"] as const)(
    "shows the icon only while the window is hidden (%s)",
    (close) =>
      Effect.gen(function* () {
        const app = yield* setup({});
        for (let round = 0; round < 2; round++) {
          assert.deepEqual(yield* app.now, { icon: false, visible: true, closeToTray: true });
          yield* app[close];
          assert.deepEqual(yield* app.now, { icon: true, visible: false, closeToTray: true });
          yield* app.open;
        }
        assert.deepEqual(yield* app.now, { icon: false, visible: true, closeToTray: true });
      }),
  );

  it.effect.each([
    { close: "closeOnLinux", iconFails: true },
    { close: "closeOnLinux", iconListed: false },
    { close: "closeOnWindows", iconFails: true },
  ] as const)("never leaves the window hidden without an icon (%o)", ({ close, ...tray }) =>
    Effect.gen(function* () {
      const app = yield* setup(tray);
      yield* app[close];
      assert.deepEqual(yield* app.now, { icon: false, visible: true, closeToTray: false });
    }),
  );
});
