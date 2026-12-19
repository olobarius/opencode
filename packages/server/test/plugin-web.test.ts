import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { Plugin } from "@opencode/schema/plugin"
import { Effect } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { readWebBundle } from "../src/plugin-web"

const id = Plugin.ID.make("acme")
const bundle = (directory: string) => ({
  directory,
  manifest: path.join(directory, "plugin.toml"),
  revision: "r1",
  options: { mode: "strict" },
})

async function writeFiles(root: string, files: Record<string, string | Uint8Array>) {
  await Promise.all(
    Object.entries(files).map(async ([rel, content]) => {
      await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true })
      await fs.writeFile(path.join(root, rel), content)
    }),
  )
}

it.live("serves the files the app runs a plugin from, with plugin.toml as JSON", () =>
  Effect.gen(function* () {
    const dir = (yield* tmpdirScoped("opencode-plugin-web-")).path
    yield* Effect.promise(() =>
      writeFiles(dir, {
        "plugin.toml": 'id = "acme"\nname = "Acme"\nversion = "0.1.0"\ncontract = "1.21"\ncapabilities = ["server-rpc"]\n',
        "init.js": "module.exports = 1",
        "lib/util.ts": "export {}",
        "types.d.ts": "declare const x: 1",
        "locales/en.json": '{"hello":"Hello"}',
        "icons/pill.svg": "<svg/>",
        "icons/a/b/c/deep.svg": "<svg/>",
        "README.md": "# Acme",
        "logo.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
        "node_modules/dep/index.js": "module.exports = 2",
        ".cache/x.js": "module.exports = 3",
        "bad.js": new Uint8Array([0xff, 0xfe, 0x00]),
      }),
    )

    const web = yield* readWebBundle(id, bundle(dir))

    expect(web?.id).toBe(id)
    expect(web?.revision).toBe("r1")
    expect(web?.options).toEqual({ mode: "strict" })
    expect(web?.manifest).toEqual({
      id: "acme",
      name: "Acme",
      version: "0.1.0",
      contract: "1.21",
      capabilities: ["server-rpc"],
    })
    expect(web?.files.map((file) => file.path)).toEqual([
      "icons/pill.svg",
      "init.js",
      "lib/util.ts",
      "locales/en.json",
      "plugin.toml",
    ])
    expect(web?.files.find((file) => file.path === "init.js")?.text).toBe("module.exports = 1")
  }),
)

it.live("skips links that leave the plugin folder", () =>
  Effect.gen(function* () {
    const root = (yield* tmpdirScoped("opencode-plugin-web-")).path
    const dir = path.join(root, "gui")
    yield* Effect.promise(async () => {
      await writeFiles(root, {
        "gui/plugin.toml": 'id = "acme"\n',
        "gui/init.js": "module.exports = 1",
        "outside/secret.js": "module.exports = 'secret'",
      })
      // A junction needs no extra rights on Windows and is a plain directory link elsewhere.
      await fs.symlink(path.join(root, "outside"), path.join(dir, "linked"), "junction")
    })

    const web = yield* readWebBundle(id, bundle(dir))

    expect(web?.files.map((file) => file.path)).toEqual(["init.js", "plugin.toml"])
  }),
)

it.live("serves nothing for a folder over the size limit or without a readable plugin.toml", () =>
  Effect.gen(function* () {
    const big = (yield* tmpdirScoped("opencode-plugin-web-")).path
    const broken = (yield* tmpdirScoped("opencode-plugin-web-")).path
    const missing = (yield* tmpdirScoped("opencode-plugin-web-")).path
    yield* Effect.promise(async () => {
      await writeFiles(big, { "plugin.toml": 'id = "acme"\n', "init.js": "x".repeat(2 * 1024 * 1024 + 1) })
      await writeFiles(broken, { "plugin.toml": "id = ", "init.js": "module.exports = 1" })
      await writeFiles(missing, { "init.js": "module.exports = 1" })
    })

    expect(yield* readWebBundle(id, bundle(big))).toBeUndefined()
    expect(yield* readWebBundle(id, bundle(broken))).toBeUndefined()
    expect(yield* readWebBundle(id, bundle(missing))).toBeUndefined()
  }),
)
