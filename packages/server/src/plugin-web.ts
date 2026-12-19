import type { Plugin } from "@opencode/schema/plugin"
import { FSUtil } from "@opencode/util/fs-util"
import { Effect, Schema } from "effect"
import { isUtf8 } from "node:buffer"
import { readdir, readFile, realpath, stat } from "node:fs/promises"
import path from "node:path"

// The same files and limits as the app's own folder reader (`sources::read_files_checked` and `kept` in
// packages/desktop/crates/opencode-plugin-runtime/src/sources.rs), so a plugin runs from the same files on the web.
const MAX_DEPTH = 16
const MAX_FILES = 512
const MAX_FILE_BYTES = 2 * 1024 * 1024
const MAX_TOTAL_BYTES = 16 * 1024 * 1024

/** A plugin's GUI folder with its files and its `plugin.toml` as JSON, or undefined when it can't be served. */
export const readWebBundle = Effect.fn("PluginWeb.read")(function* (id: Plugin.ID, bundle: Plugin.GuiBundle) {
  const files = yield* Effect.tryPromise(() => collect(bundle.directory)).pipe(
    Effect.tapError((error) => Effect.logWarning("not serving plugin GUI to the web app", { pluginID: id, error })),
    Effect.orElseSucceed(() => undefined),
  )
  const toml = files?.find((file) => file.path === "plugin.toml")
  if (!files || !toml) return undefined
  const manifest = yield* Effect.try(() => Bun.TOML.parse(toml.text)).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Json)),
    Effect.tapError((error) =>
      Effect.logWarning("not serving plugin GUI with an unreadable plugin.toml", { pluginID: id, error }),
    ),
    Effect.orElseSucceed(() => undefined),
  )
  if (manifest === undefined) return undefined
  return { id, revision: bundle.revision, options: bundle.options, manifest, files }
})

async function collect(directory: string) {
  const root = await realpath(directory)
  const state = { visited: new Set([root]), files: [] as { path: string; text: string }[], total: 0 }
  await walk(root, directory, directory, 0, state)
  return state.files.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

async function walk(
  root: string,
  base: string,
  dir: string,
  depth: number,
  state: { visited: Set<string>; files: { path: string; text: string }[]; total: number },
) {
  if (depth >= MAX_DEPTH) return
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    // Follows links only while they stay inside the plugin folder.
    const real = await realpath(full).catch(() => undefined)
    if (!real || !FSUtil.contains(root, real)) continue
    const info = await stat(real).catch(() => undefined)
    if (!info) continue
    if (info.isDirectory()) {
      if (skipped(entry.name) || state.visited.has(real)) continue
      state.visited.add(real)
      await walk(root, base, full, depth + 1, state)
      continue
    }
    const rel = path.relative(base, full).split(path.sep).join("/")
    if (!info.isFile() || !kept(rel)) continue
    if (state.files.length >= MAX_FILES) throw new Error(`plugin folder exceeds ${MAX_FILES} file limit`)
    if (info.size > MAX_FILE_BYTES) throw new Error(`plugin file exceeds ${MAX_FILE_BYTES / 1024 / 1024} MiB limit: ${rel}`)
    const bytes = await readFile(real)
    // The app skips files that aren't UTF-8.
    if (!isUtf8(bytes)) continue
    const text = bytes.toString("utf8")
    state.total += bytes.byteLength
    if (state.total > MAX_TOTAL_BYTES) throw new Error(`plugin folder exceeds ${MAX_TOTAL_BYTES / 1024 / 1024} MiB total size limit`)
    state.files.push({ path: rel, text })
  }
}

function skipped(name: string) {
  return name.startsWith(".") || name === "node_modules" || name === "target"
}

function kept(rel: string) {
  const parts = rel.split("/")
  const name = parts.pop()
  if (!name || parts.some(skipped)) return false
  const icon = parts[0] === "icons" && parts.length <= 3 && name.endsWith(".svg")
  return (
    isScript(name) ||
    name === "plugin.toml" ||
    [".json", ".html", ".css", ".wgsl"].some((ext) => name.endsWith(ext)) ||
    icon
  )
}

function isScript(name: string) {
  return [".js", ".jsx", ".tsx"].some((ext) => name.endsWith(ext)) || (name.endsWith(".ts") && !name.endsWith(".d.ts"))
}
