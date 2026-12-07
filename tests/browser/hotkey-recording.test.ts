import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L2: Browser Settings -> Hotkey Recording Flow & Blur/Cancel Race (Issue #138)', () => {
  browserIt(
    'focuses input and captures combos after clicking Record, cancels cleanly without blur/click race, and handles Escape/Backspace/macOS keys',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(async (page) => {
          await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

          // Open Settings -> Desktop & Hotkeys tab
          await page.evalJson(`(async () => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            document.querySelector('[data-testid="hud-settings-trigger"]')?.click();
            await delay(140);
            document.querySelector('[data-testid="settings-tab-desktop"]')?.click();
            await delay(140);
            return true;
          })()`);

          // 1. Click global "Record Key" button -> input auto-focuses, readOnly=true, live modifier preview works, captures Alt+Backquote (Dead key)
          const globalRecordResult = await page.evalJson<{
            focusedAfterRecordClick: boolean;
            readOnlyWhileRecording: boolean;
            recordingAttr: string | null;
            hintVisible: boolean;
            liveModifierText: string;
            capturedValue: string;
            recordingAfterCapture: string | null;
          }>(`(async () => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            const input = document.querySelector('[data-testid="global-hotkey-input"]');
            const recordBtn = document.querySelector('[data-testid="global-hotkey-record-btn"]');
            if (!input || !recordBtn) throw new Error('missing global hotkey controls');

            recordBtn.click();
            await delay(80);

            const focusedAfterRecordClick = document.activeElement === input;
            const readOnlyWhileRecording = input.readOnly;
            const recordingAttr = input.getAttribute('data-recording');
            const hintVisible = Boolean(document.querySelector('[data-testid="hotkey-recording-hint"]'));

            // Hold Shift+Alt modifier -> live preview appears
            window.dispatchEvent(new KeyboardEvent('keydown', {
              key: 'Shift',
              code: 'ShiftLeft',
              altKey: true,
              shiftKey: true,
              bubbles: true,
              cancelable: true,
            }));
            await delay(60);
            const liveModifierText = input.value;

            // Press macOS Option + Backquote (key='Dead', code='Backquote')
            window.dispatchEvent(new KeyboardEvent('keydown', {
              key: 'Dead',
              code: 'Backquote',
              altKey: true,
              shiftKey: false,
              bubbles: true,
              cancelable: true,
            }));
            await delay(80);

            return {
              focusedAfterRecordClick,
              readOnlyWhileRecording,
              recordingAttr,
              hintVisible,
              liveModifierText,
              capturedValue: input.value,
              recordingAfterCapture: input.getAttribute('data-recording'),
            };
          })()`);

          expect(globalRecordResult.focusedAfterRecordClick).toBe(true);
          expect(globalRecordResult.readOnlyWhileRecording).toBe(true);
          expect(globalRecordResult.recordingAttr).toBe('true');
          expect(globalRecordResult.hintVisible).toBe(true);
          expect(globalRecordResult.liveModifierText).toContain('…');
          expect(globalRecordResult.capturedValue).toBe('Alt+Backquote');
          expect(globalRecordResult.recordingAfterCapture).toBe('false');

          // 2. Real CDP mouse click on "Cancel Recording" while input is focused -> NO blur/click reversal race
          const cancelBtnBox = await page.evalJson<{ x: number; y: number }>(`(async () => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            const recordBtn = document.querySelector('[data-testid="global-hotkey-record-btn"]');
            recordBtn.click();
            await delay(80);
            const rect = recordBtn.getBoundingClientRect();
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
          })()`);

          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: cancelBtnBox.x,
            y: cancelBtnBox.y,
            button: 'left',
            clickCount: 1,
          });
          await page.cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: cancelBtnBox.x,
            y: cancelBtnBox.y,
            button: 'left',
            clickCount: 1,
          });

          const afterRealCancelClick = await page.evalJson<{
            recording: string | null;
            draftPreserved: string;
          }>(`(async () => {
            await new Promise((r) => setTimeout(r, 100));
            const input = document.querySelector('[data-testid="global-hotkey-input"]');
            return {
              recording: input?.getAttribute('data-recording') ?? null,
              draftPreserved: input?.value ?? '',
            };
          })()`);

          expect(afterRealCancelClick).toEqual({
            recording: 'false',
            draftPreserved: 'Alt+Backquote',
          });

          // 3. Escape cancels recording without closing Settings modal; Cmd+, records without closing Settings; Backspace clears draft
          const escAndClearCheck = await page.evalJson<{
            recordingAfterEsc: string | null;
            modalStillOpenAfterEsc: boolean;
            draftAfterEsc: string;
            capturedCommaHotkey: string;
            modalStillOpenAfterComma: boolean;
            draftAfterBackspace: string;
            recordingAfterBackspace: string | null;
          }>(`(async () => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            const input = document.querySelector('[data-testid="global-hotkey-input"]');
            const recordBtn = document.querySelector('[data-testid="global-hotkey-record-btn"]');

            // Start recording and press Escape
            recordBtn.click();
            await delay(60);
            window.dispatchEvent(new KeyboardEvent('keydown', {
              key: 'Escape',
              code: 'Escape',
              bubbles: true,
              cancelable: true,
            }));
            await delay(60);
            const recordingAfterEsc = input.getAttribute('data-recording');
            const modalStillOpenAfterEsc = Boolean(document.querySelector('[role="dialog"]'));
            const draftAfterEsc = input.value;

            // Start recording and press Ctrl/Meta + Comma (app shortcut Cmd+, must be intercepted & recorded)
            recordBtn.click();
            await delay(60);
            window.dispatchEvent(new KeyboardEvent('keydown', {
              key: ',',
              code: 'Comma',
              ctrlKey: true,
              metaKey: false,
              bubbles: true,
              cancelable: true,
            }));
            await delay(60);
            const capturedCommaHotkey = input.value;
            const modalStillOpenAfterComma = Boolean(document.querySelector('[role="dialog"]'));

            // Start recording and press bare Backspace -> clears draft
            recordBtn.click();
            await delay(60);
            window.dispatchEvent(new KeyboardEvent('keydown', {
              key: 'Backspace',
              code: 'Backspace',
              bubbles: true,
              cancelable: true,
            }));
            await delay(60);

            return {
              recordingAfterEsc,
              modalStillOpenAfterEsc,
              draftAfterEsc,
              capturedCommaHotkey,
              modalStillOpenAfterComma,
              draftAfterBackspace: input.value,
              recordingAfterBackspace: input.getAttribute('data-recording'),
            };
          })()`);

          expect(escAndClearCheck.recordingAfterEsc).toBe('false');
          expect(escAndClearCheck.modalStillOpenAfterEsc).toBe(true);
          expect(escAndClearCheck.draftAfterEsc).toBe('Alt+Backquote');
          expect(escAndClearCheck.capturedCommaHotkey).toMatch(/^(Control|CommandOrControl)\+Comma$/);
          expect(escAndClearCheck.modalStillOpenAfterComma).toBe(true);
          expect(escAndClearCheck.draftAfterBackspace).toBe('');
          expect(escAndClearCheck.recordingAfterBackspace).toBe('false');

          // 4. Edge drawer recording + IME Process key + Cancel button via real mouse event
          const edgeResult = await page.evalJson<{
            edgeCaptured: string;
            edgeRecordingAfterCapture: string | null;
          }>(`(async () => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            const edgeInput = document.querySelector('[data-testid="edge-hotkey-input-left"]');
            const edgeBtn = document.querySelector('[data-testid="edge-hotkey-record-btn-left"]');
            if (!edgeInput || !edgeBtn) throw new Error('missing edge left hotkey controls');
            edgeBtn.scrollIntoView({ block: 'center' });
            await delay(60);

            edgeBtn.click();
            await delay(60);
            window.dispatchEvent(new KeyboardEvent('keydown', {
              key: 'Process',
              code: 'BracketLeft',
              altKey: true,
              shiftKey: true,
              bubbles: true,
              cancelable: true,
            }));
            await delay(60);
            return {
              edgeCaptured: edgeInput.value,
              edgeRecordingAfterCapture: edgeInput.getAttribute('data-recording'),
            };
          })()`);

          expect(edgeResult).toEqual({
            edgeCaptured: 'Alt+Shift+BracketLeft',
            edgeRecordingAfterCapture: 'false',
          });

          expect(page.errors).toEqual([]);
        });
      });
    },
  );
});
