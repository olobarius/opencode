import { Location } from "@opencode/schema/location"
import { Plugin } from "@opencode/schema/plugin"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { InvalidRequestError, PluginNotFoundError, ServiceUnavailableError } from "../errors.js"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

/** A plugin's Psychoscript `./gui-experimental` folder as the web app loads it. */
export const WebBundle = Schema.Struct({
  id: Plugin.ID,
  /** Changes whenever the plugin, its options or its manifest change. */
  revision: Plugin.GuiBundle.fields.revision,
  options: Plugin.GuiBundle.fields.options,
  /** `plugin.toml` as JSON, since the web app has no TOML parser. */
  manifest: Schema.Json,
  /** The files the app runs a plugin from, by `/`-separated path inside the folder, sorted. */
  files: Schema.Array(Schema.Struct({ path: Schema.String, text: Schema.String })),
}).annotate({ identifier: "Plugin.WebBundle" })

export const PluginGroup = HttpApiGroup.make("server.plugin")
  .add(
    HttpApiEndpoint.get("plugin.list", "/api/plugin", {
      query: LocationQuery,
      success: Location.response(Schema.Array(Plugin.Info)),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "plugin.list",
          summary: "List plugins",
          description: "Retrieve enabled server plugins and their current status.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("plugin.gui", "/api/plugin/gui", {
      query: Schema.Struct({
        ...LocationQuery.fields,
        id: Plugin.ID,
      }),
      success: Location.response(Plugin.GuiBundle),
      error: PluginNotFoundError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "plugin.gui",
          summary: "Read plugin GUI manifest",
          description:
            "Read an active plugin's Psychoscript `./gui-experimental` manifest descriptor (`directory`, `manifest`, `revision`, and `options`). Fails with not found when no active plugin has the id or the plugin exports no supported `./gui-experimental` manifest.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("plugin.web", "/api/experimental/plugin/web", {
      query: LocationQuery,
      success: Location.response(Schema.Array(WebBundle)),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.plugin.web",
          summary: "Read plugin GUIs for the web app",
          description:
            "Read the Psychoscript `./gui-experimental` folders of active plugins listed in the global config's `experimental.plugin_gui_web`, with the files the app runs a plugin from, so the web app can load them. Empty when the list is empty. Experimental: may change without compatibility guarantees.",
          transform: (operation) => ({ ...operation, tags: ["experimental"] }),
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("plugin.check", "/api/plugin/check", {
      query: LocationQuery,
      payload: Schema.Struct({ target: Schema.String.pipe(Schema.optional) }),
      success: Location.response(Schema.Array(Plugin.Info)),
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "plugin.check",
          summary: "Check plugin updates",
          description: "Check one or all package plugins for available updates.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("plugin.update", "/api/plugin/update", {
      query: LocationQuery,
      payload: Schema.Struct({ targets: Schema.Array(Schema.String) }),
      success: HttpApiSchema.NoContent,
      error: [InvalidRequestError, ServiceUnavailableError],
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "plugin.update",
          summary: "Update plugins",
          description:
            "Update package plugins concurrently and notify active locations to reload them. Responds once every update has finished; fails when any update fails.",
        }),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "plugin",
      description: "Experimental plugin routes.",
    }),
  )
