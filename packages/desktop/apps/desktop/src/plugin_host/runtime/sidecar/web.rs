//! `wasm32` Psychoscript `./gui-experimental` plugins from the connected server
//! (`GET /api/experimental/plugin/web`): the browser can't read the plugin folders, so the server
//! sends the files of the plugins its global config allows (`experimental.plugin_gui_web`).
//! They adopt as `Tier::Package` and ask for trust like the desktop's local packages. A plugin
//! that changes on the server takes effect after a page reload; `plugin.updated` only adopts
//! plugins that weren't there yet (a cold server loads its plugins after the first fetch).

use std::cell::RefCell;
use std::path::PathBuf;

use opencode_kit::client::is_plugin_endpoint_unsupported;
use opencode_plugin_runtime::sources::{parse_json, placeholder_manifest};
use rune_psychoscript::LogLevel;
use serde::Deserialize;

use super::super::{boot, poll_state, sources};
use crate::App;
use crate::plugin_host::{Origin, Tier, console, tasks};

const PATH: &str = "/api/experimental/plugin/web";

#[derive(Deserialize)]
struct Reply {
    data: Vec<Bundle>,
}

#[derive(Deserialize)]
struct Bundle {
    id: String,
    #[serde(default)]
    options: serde_json::Value,
    manifest: serde_json::Value,
    files: Vec<File>,
}

#[derive(Deserialize)]
struct File {
    path: String,
    text: String,
}

enum State {
    /// Nothing fetched yet: waits for the window to take package plugins.
    Idle,
    Fetching,
    /// `plugin.updated` arrived during the fetch, so its answer may be stale: fetch once more.
    FetchingStale,
    Settled,
}

enum Event {
    Ready,
    PluginsUpdated,
    Fetched(Result<Vec<Bundle>, String>),
}

enum Effect {
    Fetch,
    Adopt(Vec<Bundle>),
    Warn(String),
}

fn step(state: &mut State, event: Event) -> Vec<Effect> {
    let (next, effects) = match (std::mem::replace(state, State::Idle), event) {
        (State::Idle, Event::Ready) | (State::Settled, Event::PluginsUpdated) => (State::Fetching, vec![Effect::Fetch]),
        (State::Fetching | State::FetchingStale, Event::PluginsUpdated) => (State::FetchingStale, Vec::new()),
        (State::Fetching, Event::Fetched(result)) => (State::Settled, vec![settle(result)]),
        (State::FetchingStale, Event::Fetched(result)) => (State::Fetching, vec![settle(result), Effect::Fetch]),
        (other, _) => (other, Vec::new()),
    };
    *state = next;
    effects
}

fn settle(result: Result<Vec<Bundle>, String>) -> Effect {
    match result {
        Ok(bundles) => Effect::Adopt(bundles),
        Err(err) => Effect::Warn(err),
    }
}

thread_local! {
    static STATE: RefCell<State> = const { RefCell::new(State::Idle) };
    /// The finished fetch's answer, until the window's next poll takes it.
    static DONE: RefCell<Option<Result<Vec<Bundle>, String>>> = const { RefCell::new(None) };
}

fn ready(app: &App) -> bool {
    let plugins = rune::Tracked::untracked(&app.plugins);
    !crate::flag("--no-plugins")
        && app.live()
        && plugins.boot.folders_read()
        && !plugins.boot.has_higher_priority_later()
        && plugins.records_known
}

pub(crate) fn has_pending_work(app: &App) -> bool {
    ready(app) && (DONE.with_borrow(Option::is_some) || STATE.with_borrow(|s| matches!(s, State::Idle)))
}

pub(crate) fn poll_window(app: &mut App) -> bool {
    if !ready(app) {
        return false;
    }
    let mut changed = false;
    if let Some(result) = DONE.take() {
        changed |= run(app, Event::Fetched(result));
    }
    changed | run(app, Event::Ready)
}

pub(crate) fn on_plugins_updated(app: &mut App) {
    run(app, Event::PluginsUpdated);
}

fn run(app: &mut App, event: Event) -> bool {
    let mut changed = false;
    for effect in STATE.with_borrow_mut(|s| step(s, event)) {
        match effect {
            Effect::Fetch => fetch(app),
            Effect::Adopt(bundles) => {
                for bundle in bundles {
                    boot::adopt_one(app, found(bundle), None, None);
                    changed = true;
                }
                if changed {
                    poll_state::mark_dirty(app);
                }
            }
            Effect::Warn(err) => console::push("opencode", LogLevel::Warn, &format!("Plugin GUIs from the server: {err}")),
        }
    }
    changed
}

fn fetch(app: &App) {
    let Some(server) = app.live_server_cloned() else {
        DONE.set(Some(Err("not connected to a server".to_owned())));
        return;
    };
    let waker = rune::Tracked::untracked(&app.plugins).waker.clone();
    tasks::run_async(async move {
        let result = match server.get(PATH).await {
            Ok(body) => serde_json::from_value::<Reply>(body).map(|reply| reply.data).map_err(|e| e.to_string()),
            // An official server has no such route: nothing to load, nothing to report.
            Err(err) if is_plugin_endpoint_unsupported(&err) => Ok(Vec::new()),
            Err(err) => Err(err.to_string()),
        };
        DONE.set(Some(result));
        if let Some(w) = &waker {
            w();
        }
    });
}

fn found(bundle: Bundle) -> sources::Found {
    let files: Vec<(String, String)> = bundle.files.into_iter().map(|f| (f.path, f.text)).collect();
    let hash = sources::content_hash(&files);
    let (manifest, error) = match parse_json(&bundle.manifest.to_string()) {
        Ok(manifest) => (manifest, None),
        Err(err) => (placeholder_manifest(&bundle.id, &bundle.id), Some(format!("plugin.toml: {err}"))),
    };
    sources::Found {
        origin: Origin::Dir {
            dir: PathBuf::from(format!("web/{}", manifest.id)),
            files: files.into(),
        },
        manifest,
        tier: Tier::Package,
        hash: error.is_none().then_some(hash),
        error,
        options: Some(bundle.options).filter(serde_json::Value::is_object),
        provenance: Some(bundle.id),
    }
}
