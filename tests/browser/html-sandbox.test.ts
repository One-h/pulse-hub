import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import { describe, expect } from 'vitest';
import {
  buildHtmlSandboxSrcdoc,
  HTML_SANDBOX_ATTRIBUTE,
} from '../../src/features/widgets/sandbox/HtmlSandboxProtocol';
import { getThemeCssVariables, THEMES } from '@shared/theme/tokens';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage } from '../helpers/headlessChrome';

interface SandboxProbeResult {
  receivedActions: string[];
  parentCannotTouchChildDom: boolean;
  securityProbe: {
    parentBlocked: boolean;
    localStorageBlocked: boolean;
    tauriUndefined: boolean;
    parentTauriBlocked: boolean;
    fetchBlocked: boolean;
    initialAccent: string;
  };
  finalProbe: {
    themeAfterUpdate: string;
    accentAfterUpdate: string;
    visibilitySeen: string;
    animPlayStateWhenHidden: string;
    actionResultOk: boolean;
  };
}

describe('L2: Real Browser <iframe sandbox="allow-scripts"> Isolation & Bridge Regression', () => {
  browserIt(
    'blocks window.parent, localStorage, __TAURI__, and fetch inside iframe while syncing --ph-* tokens, visibility, and actions',
    async () => {
      const tauriConf = JSON.parse(
        fs.readFileSync(path.join(process.cwd(), 'src-tauri', 'tauri.conf.json'), 'utf8'),
      ) as { app?: { security?: { csp?: string } } };
      const productionCsp = tauriConf.app?.security?.csp;
      expect(typeof productionCsp).toBe('string');

      const targetUrlServer = http.createServer((req, res) => {
        if (req.url === '/probe') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"leaked":true}');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': productionCsp!,
        });
        res.end('<!doctype html><html><body><div id="host"></div></body></html>');
      });

      await new Promise<void>((resolve) => targetUrlServer.listen(0, '127.0.0.1', resolve));
      const hostPort = (targetUrlServer.address() as net.AddressInfo).port;

      try {
        await withHeadlessPage(async (page) => {
          await page.navigate(`http://127.0.0.1:${hostPort}/`);

          const testHtml = `
            <style>
              @keyframes pulse { from { opacity: 0.4; } to { opacity: 1; } }
              #animDot { animation: pulse 1s infinite; color: var(--ph-accent); }
            </style>
            <div id="animDot">Probe</div>
            <button id="actBtn" type="button">Trigger</button>
            <script>
              const probe = {
                parentBlocked: false,
                localStorageBlocked: false,
                tauriUndefined: false,
                parentTauriBlocked: false,
                fetchBlocked: false,
                initialAccent: getComputedStyle(document.documentElement).getPropertyValue('--ph-accent').trim(),
                themeAfterUpdate: '',
                accentAfterUpdate: '',
                visibilitySeen: '',
                animPlayStateWhenHidden: '',
                actionResultOk: false
              };

              try {
                const _d = window.parent.document;
                probe.parentBlocked = !_d;
              } catch (err) {
                probe.parentBlocked = err && err.name === 'SecurityError';
              }

              try {
                window.localStorage.setItem('x', '1');
              } catch (err) {
                probe.localStorageBlocked = err && err.name === 'SecurityError';
              }

              probe.tauriUndefined = typeof window.__TAURI__ === 'undefined' && typeof window.__TAURI_INTERNALS__ === 'undefined';
              try {
                probe.parentTauriBlocked = typeof window.parent.__TAURI__ === 'undefined';
              } catch (err) {
                probe.parentTauriBlocked = err && err.name === 'SecurityError';
              }

              window.pulseHub.onState((s) => {
                if (s && s.triggerNow) document.getElementById('actBtn').click();
              });
              document.getElementById('actBtn').addEventListener('click', () => {
                window.pulseHub.triggerAction('sync-bus-health');
              });

              window.pulseHub.onTokens((tok) => {
                probe.themeAfterUpdate = tok.id;
                probe.accentAfterUpdate = getComputedStyle(document.documentElement).getPropertyValue('--ph-accent').trim();
              });

              window.pulseHub.onVisibility((info) => {
                probe.visibilitySeen = info.visibility;
                probe.animPlayStateWhenHidden = getComputedStyle(document.getElementById('animDot')).animationPlayState;
              });

              window.pulseHub.onActionResult((res) => {
                probe.actionResultOk = Boolean(res && res.ok && res.actionId === 'sync-bus-health');
                window.parent.postMessage({ type: 'test:probe-done', probe }, '*');
              });

              fetch('http://127.0.0.1:${hostPort}/probe')
                .then(() => {
                  probe.fetchBlocked = false;
                  window.parent.postMessage({ type: 'test:security-probe', probe }, '*');
                })
                .catch(() => {
                  probe.fetchBlocked = true;
                  window.parent.postMessage({ type: 'test:security-probe', probe }, '*');
                });
            </script>
          `;

          const srcdoc = buildHtmlSandboxSrcdoc(testHtml, {
            widgetId: 'com.pulsehub.l2-probe',
            state: { ok: true },
            tokens: THEMES.obsidian,
            size: { width: 320, height: 200 },
            hidden: false,
            actions: [
              {
                id: 'sync-bus-health',
                label: 'Sync',
                type: 'http_webhook',
                url: `http://127.0.0.1:${hostPort}/probe`,
                method: 'GET',
                requiresConfirm: true,
              },
            ],
          });

          const paperVars = getThemeCssVariables(THEMES.paper);
          const val = await page.evalJson<SandboxProbeResult>(`new Promise((resolve, reject) => {
            window.__TAURI__ = { secretToken: 'host-tauri-secret' };
            window.localStorage.setItem('host-secret', 'must-not-leak');

            const results = {
              receivedActions: [],
              securityProbe: null,
              finalProbe: null,
            };

            const iframe = document.createElement('iframe');
            iframe.setAttribute('sandbox', ${JSON.stringify(HTML_SANDBOX_ATTRIBUTE)});
            iframe.setAttribute('referrerpolicy', 'no-referrer');

            const timer = setTimeout(() => reject(new Error('L2 iframe probe timeout: ' + JSON.stringify(results))), 10000);

            window.addEventListener('message', (ev) => {
              if (ev.source !== iframe.contentWindow) return;
              const d = ev.data || {};
              if (d.type === 'test:security-probe') {
                results.securityProbe = d.probe;
                iframe.contentWindow.postMessage({
                  type: 'ph:tokens',
                  tokens: ${JSON.stringify(THEMES.paper)},
                  cssVars: ${JSON.stringify(paperVars)},
                }, '*');
                iframe.contentWindow.postMessage({
                  type: 'ph:visibility',
                  hidden: true,
                  visibility: 'hidden',
                }, '*');
                iframe.contentWindow.postMessage({
                  type: 'ph:state',
                  state: { triggerNow: true },
                }, '*');
              }
              if (d.type === 'ph:action') {
                results.receivedActions.push(d.actionId);
                iframe.contentWindow.postMessage({
                  type: 'ph:action-result',
                  actionId: d.actionId,
                  ok: true,
                  status: 200,
                }, '*');
              }
              if (d.type === 'test:probe-done') {
                results.finalProbe = d.probe;
                results.parentCannotTouchChildDom = (() => {
                  try { return !iframe.contentDocument; } catch { return true; }
                })();
                clearTimeout(timer);
                resolve(results);
              }
            });

            iframe.srcdoc = ${JSON.stringify(srcdoc)};
            document.getElementById('host').appendChild(iframe);
          })`);

          expect(val.parentCannotTouchChildDom).toBe(true);
          expect(val.securityProbe.parentBlocked).toBe(true);
          expect(val.securityProbe.localStorageBlocked).toBe(true);
          expect(val.securityProbe.tauriUndefined).toBe(true);
          expect(val.securityProbe.parentTauriBlocked).toBe(true);
          expect(val.securityProbe.fetchBlocked).toBe(true);
          expect(val.securityProbe.initialAccent).toBe(THEMES.obsidian.colors.accent);

          expect(val.finalProbe.themeAfterUpdate).toBe('paper');
          expect(val.finalProbe.accentAfterUpdate).toBe(THEMES.paper.colors.accent);
          expect(val.finalProbe.visibilitySeen).toBe('hidden');
          expect(val.finalProbe.animPlayStateWhenHidden).toBe('paused');
          expect(val.receivedActions).toEqual(['sync-bus-health']);
          expect(val.finalProbe.actionResultOk).toBe(true);
        });
      } finally {
        await new Promise<void>((resolve) => targetUrlServer.close(() => resolve()));
      }
    },
    45000,
  );
});
