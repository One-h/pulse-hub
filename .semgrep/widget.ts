// ruleid: widget-raw-invoke
invoke('read_secret');
// ruleid: widget-raw-invoke
window.__TAURI_INTERNALS__.invoke('foo');
// ruleid: widget-raw-invoke
import { invoke as rawCall } from "@tauri-apps/api/core";
// ok: widget-raw-invoke
port.postMessage({ type: 'ph:ready' });
