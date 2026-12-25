// oxlint-disable effecttsgo/node-builtin-import -- runs the GT CLI over real source files.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { expect, it } from "vite-plus/test";

import gtConfig from "../../gt.config.json";

type Catalog = Record<string, unknown>;
const catalogs = import.meta.glob<Catalog>("./mod/*.json", { eager: true, import: "default" });

/** The messages in the files that gt.config.json hides from `vp run i18n:check`. */
async function scanModFiles(): Promise<Catalog> {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-mod-i18n-"));
  try {
    const modFiles = gtConfig.src.filter((glob) => glob.startsWith("!src/"));
    const src = [...modFiles.map((glob) => glob.slice(1)), "!**/*.test.{ts,tsx}"];
    const gt = { output: NodePath.join(dir, "[locale].json") };
    const config = NodePath.join(dir, "gt.config.json");
    await NodeFSP.writeFile(config, JSON.stringify({ ...gtConfig, src, files: { gt } }));
    await NodeUtil.promisify(NodeChildProcess.execFile)(
      "node",
      ["node_modules/gt/bin/main.js", "generate", "--source-only", "--config", config],
      { cwd: NodePath.resolve(import.meta.dirname, "../..") },
    );
    return JSON.parse(await NodeFSP.readFile(NodePath.join(dir, "en.json"), "utf8"));
  } finally {
    await NodeFSP.rm(dir, { recursive: true });
  }
}

const without = (catalog: Catalog, other: Catalog) =>
  Object.fromEntries(Object.entries(catalog).filter(([key]) => !Object.hasOwn(other, key)));

// Outside the tests: a cold start of the CLI can pass their time limit on a busy machine.
const used = await scanModFiles();

// Also the ones upstream has today, so a message it drops or rewords cannot leave the mod in English.
it("translates every message of the mod's files to Spanish", () => {
  expect(without(used, catalogs["./mod/es.json"] ?? {})).toEqual({});
});

it.each(Object.entries(catalogs))("%s has no message that nothing uses", (_path, catalog) => {
  expect(without(catalog, used)).toEqual({});
});
