// ruleid: web-raw-html
const card = <div dangerouslySetInnerHTML={{ __html: data }} />;
// ok: web-raw-html
const safe = <div>{data}</div>;
// ruleid: web-dynamic-code
eval(data);
// ruleid: web-dynamic-code
const run = new Function('data', code);
// ok: web-dynamic-code
const value = JSON.parse(data);
// ruleid: web-wildcard-message
window.parent.postMessage(data, '*');
// ruleid: web-wildcard-message
child?.postMessage(data, {targetOrigin: '*'});
// ok: web-wildcard-message
child.postMessage(data, 'https://example.org');
// ruleid: web-dynamic-code
new Function('fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'self', 'globalThis', raw);
// ruleid: web-raw-html
React.createElement("div", { dangerouslySetInnerHTML: { __html: html } });
