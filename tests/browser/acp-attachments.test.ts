import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

// Valid 1x1 blue PNG base64 for deterministic clipboard paste / file upload / drag-drop tests
const SAMPLE_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==';

describe('L3: ACP Multimodal Image & File Attachments across Card, Focus Modal & Drawer (Issue #181)', () => {
  browserIt(
    'supports attach button, clipboard paste, drag-and-drop, preview/remove, pure-attachment send, lightbox, persistence, capability notice, and queue across card, focus modal & drawer with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // Helper snippet injected once on window for deterministic waitFor polling & File creation
            const createSessionCards = await page.evalJson<{
              claudeId: string;
              dshId: string;
            }>(`(async () => {
              const waitFor = async (fn, timeoutMs = 6000) => {
                const start = Date.now();
                while (Date.now() - start < timeoutMs) {
                  const res = fn();
                  if (res) return res;
                  await new Promise((r) => setTimeout(r, 40));
                }
                throw new Error('waitFor timed out');
              };

              const setInput = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };

              const spawnCard = async (engineMatch, cwd) => {
                document.querySelector('.canvas-add-card-btn').click();
                const chip = await waitFor(() =>
                  Array.from(document.querySelectorAll('.add-card-acp-engine-chip'))
                    .find((el) => el.textContent && el.textContent.toLowerCase().includes(engineMatch)),
                );
                chip.click();
                const cwdInput = await waitFor(() =>
                  document.querySelector('[data-testid="acp-cwd-input"], .add-card-acp-section input'),
                );
                setInput(cwdInput, cwd);
                document.querySelector('.add-card-acp-section button[type="submit"]').click();
                const card = await waitFor(() =>
                  document.querySelector('.acp-session-card[data-acp-engine="' + engineMatch + '"]'),
                );
                return card.getAttribute('data-session-id') || '';
              };

              const claudeId = await spawnCard('claude', '/tmp/projects/attachments-ui');
              const dshId = await spawnCard('dsh', '/tmp/projects/attachments-fallback');
              return { claudeId, dshId };
            })()`);

            expect(createSessionCards.claudeId).not.toBe('');
            expect(createSessionCards.dshId).not.toBe('');

            // 1. ACP Session Card: upload via file input, paste image, drag-and-drop file, reject SVG paste, remove item, pure-attachment send, lightbox open & Escape close
            const cardResult = await page.evalJson<{
              svgRejected: boolean;
              dragHighlighted: boolean;
              draftCountAfterAllAdds: number;
              draftCountAfterRemove: number;
              sendEnabledWithPureAttachment: boolean;
              sentImageCount: number;
              sentFileCount: number;
              lightboxOpened: boolean;
              lightboxClosedOnEsc: boolean;
            }>(`(async () => {
              const waitFor = async (fn, timeoutMs = 6000) => {
                const start = Date.now();
                while (Date.now() - start < timeoutMs) {
                  const res = fn();
                  if (res) return res;
                  await new Promise((r) => setTimeout(r, 40));
                }
                throw new Error('waitFor timed out');
              };

              const b64ToFile = (b64, name, type) => {
                const bin = atob(b64);
                const bytes = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
                return new File([bytes], name, { type });
              };

              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(createSessionCards.claudeId)} + '"]');
              const body = card.querySelector('.acp-card-body');
              const textarea = card.querySelector('.acp-composer-input');
              const fileInput = card.querySelector('[data-testid="acp-attach-file-input"]');

              // 1a. Unsafe SVG paste should trigger validation error banner and NOT add a draft attachment
              const svgDt = new DataTransfer();
              svgDt.items.add(new File(['<svg><script>alert(1)</script></svg>'], 'evil.svg', { type: 'image/svg+xml' }));
              const svgPasteEv = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: svgDt });
              textarea.dispatchEvent(svgPasteEv);
              const errEl = await waitFor(() => card.querySelector('[data-testid="acp-attachment-error"]'));
              const svgRejected = Boolean(errEl && card.querySelectorAll('[data-testid="acp-draft-attachment"]').length === 0);

              // 1b. Paste valid PNG image
              const pngFile = b64ToFile(${JSON.stringify(SAMPLE_PNG_B64)}, 'pasted-shot.png', 'image/png');
              const pasteDt = new DataTransfer();
              pasteDt.items.add(pngFile);
              textarea.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: pasteDt }));
              await waitFor(() => card.querySelectorAll('[data-testid="acp-draft-attachment"][data-attachment-kind="image"]').length === 1);

              // 1c. Upload text file via hidden file input (attach button fallback in browser preview)
              const uploadDt = new DataTransfer();
              uploadDt.items.add(new File(['hello log line\\n'], 'server.log', { type: 'text/plain' }));
              Object.defineProperty(fileInput, 'files', { value: uploadDt.files, configurable: true });
              fileInput.dispatchEvent(new Event('change', { bubbles: true }));
              await waitFor(() => card.querySelectorAll('[data-testid="acp-draft-attachment"]').length === 2);

              // 1d. Drag-and-drop another file onto the card body and verify highlight state
              const dropDt = new DataTransfer();
              dropDt.items.add(new File(['{"ok":true}'], 'config.json', { type: 'application/json' }));
              body.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dropDt }));
              body.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dropDt }));
              const overlay = await waitFor(() => card.querySelector('[data-testid="acp-drop-overlay"]'));
              const dragHighlighted = Boolean(overlay && body.getAttribute('data-drag-active') === 'true');
              body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dropDt }));
              await waitFor(() => card.querySelectorAll('[data-testid="acp-draft-attachment"]').length === 3);
              const draftCountAfterAllAdds = card.querySelectorAll('[data-testid="acp-draft-attachment"]').length;

              // 1e. Remove one pending attachment
              card.querySelectorAll('[data-testid="acp-draft-attachment-remove"]')[2].click();
              await waitFor(() => card.querySelectorAll('[data-testid="acp-draft-attachment"]').length === 2);
              const draftCountAfterRemove = card.querySelectorAll('[data-testid="acp-draft-attachment"]').length;

              // 1f. Verify pure-attachment send (textarea is empty)
              const sendBtn = card.querySelector('.acp-send-btn');
              const sendEnabledWithPureAttachment = Boolean(sendBtn && !sendBtn.disabled);
              sendBtn.click();

              // Wait for user message attachments to render in timeline
              await waitFor(() =>
                card.querySelectorAll('[data-testid="acp-message-attachment-image"]').length === 1 &&
                card.querySelectorAll('[data-testid="acp-message-attachment-file"]').length === 1,
              );
              const sentImageCount = card.querySelectorAll('[data-testid="acp-message-attachment-image"]').length;
              const sentFileCount = card.querySelectorAll('[data-testid="acp-message-attachment-file"]').length;

              // 1g. Click sent image thumbnail to open lightbox, then press Escape to close
              const imgBtn = await waitFor(() => {
                const btn = card.querySelector('[data-testid="acp-message-attachment-image"]');
                return btn && !btn.disabled ? btn : null;
              });
              imgBtn.click();
              const lb = await waitFor(() => document.querySelector('[data-testid="acp-image-lightbox"]'));
              const lightboxOpened = Boolean(lb && lb.querySelector('img'));
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              await waitFor(() => !document.querySelector('[data-testid="acp-image-lightbox"]'));
              const lightboxClosedOnEsc = !document.querySelector('[data-testid="acp-image-lightbox"]');

              // Wait for preview turn to finish before reload so session status settles cleanly
              await waitFor(() =>
                Boolean(card.querySelector('.acp-msg-assistant')) &&
                !card.querySelector('.acp-status-dot.status-running'),
              );

              return {
                svgRejected,
                dragHighlighted,
                draftCountAfterAllAdds,
                draftCountAfterRemove,
                sendEnabledWithPureAttachment,
                sentImageCount,
                sentFileCount,
                lightboxOpened,
                lightboxClosedOnEsc,
              };
            })()`);

            expect(cardResult.svgRejected).toBe(true);
            expect(cardResult.dragHighlighted).toBe(true);
            expect(cardResult.draftCountAfterAllAdds).toBe(3);
            expect(cardResult.draftCountAfterRemove).toBe(2);
            expect(cardResult.sendEnabledWithPureAttachment).toBe(true);
            expect(cardResult.sentImageCount).toBe(1);
            expect(cardResult.sentFileCount).toBe(1);
            expect(cardResult.lightboxOpened).toBe(true);
            expect(cardResult.lightboxClosedOnEsc).toBe(true);

            // 2. Reload page and verify persisted timeline attachments & image thumbnail recover cleanly
            await page.reload({ waitAfterLoadMs: 700 });

            const persistedCard = await page.evalJson<{
              hasRestoredImageThumb: boolean;
              hasRestoredFileChip: boolean;
            }>(`(async () => {
              const waitFor = async (fn, timeoutMs = 6000) => {
                const start = Date.now();
                while (Date.now() - start < timeoutMs) {
                  const res = fn();
                  if (res) return res;
                  await new Promise((r) => setTimeout(r, 40));
                }
                throw new Error('waitFor timed out');
              };
              const card = await waitFor(() =>
                document.querySelector('[data-session-id="' + ${JSON.stringify(createSessionCards.claudeId)} + '"]'),
              );
              const imgThumb = await waitFor(() =>
                card.querySelector('[data-testid="acp-message-attachment-image"] img'),
              );
              const fileChip = card.querySelector('[data-testid="acp-message-attachment-file"]');
              return {
                hasRestoredImageThumb: Boolean(imgThumb && imgThumb.getAttribute('src')?.startsWith('data:image/png;base64,')),
                hasRestoredFileChip: Boolean(fileChip && fileChip.getAttribute('data-attachment-name') === 'server.log'),
              };
            })()`);
            expect(persistedCard.hasRestoredImageThumb).toBe(true);
            expect(persistedCard.hasRestoredFileChip).toBe(true);

            // 3. Capability degradation notice on DSH card (image: false) + Focus Modal paste, send, lightbox Esc keeps Focus Modal open
            const focusAndNoticeResult = await page.evalJson<{
              dshShowsFallbackNotice: boolean;
              focusSentWithAttachment: boolean;
              escClosedOnlyLightbox: boolean;
            }>(`(async () => {
              const waitFor = async (fn, timeoutMs = 6000) => {
                const start = Date.now();
                while (Date.now() - start < timeoutMs) {
                  const res = fn();
                  if (res) return res;
                  await new Promise((r) => setTimeout(r, 40));
                }
                throw new Error('waitFor timed out');
              };
              const b64ToFile = (b64, name, type) => {
                const bin = atob(b64);
                const bytes = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
                return new File([bytes], name, { type });
              };

              // Paste image into DSH card -> should display capability fallback notice
              const dshCard = document.querySelector('[data-session-id="' + ${JSON.stringify(createSessionCards.dshId)} + '"]');
              const dshInput = dshCard.querySelector('.acp-composer-input');
              const dt1 = new DataTransfer();
              dt1.items.add(b64ToFile(${JSON.stringify(SAMPLE_PNG_B64)}, 'fallback.png', 'image/png'));
              dshInput.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt1 }));
              const notice = await waitFor(() => dshCard.querySelector('[data-testid="acp-attachment-capability-notice"]'));
              const dshShowsFallbackNotice = Boolean(notice);

              // Open Focus Modal for Claude card, paste image + type text, send, open lightbox, press Escape -> Focus Modal stays open!
              const claudeCard = document.querySelector('[data-session-id="' + ${JSON.stringify(createSessionCards.claudeId)} + '"]');
              claudeCard.querySelector('.acp-focus-btn').click();
              const modal = await waitFor(() => document.querySelector('.acp-focus-modal'));
              const focusInput = modal.querySelector('.acp-composer-input');
              const dt2 = new DataTransfer();
              dt2.items.add(b64ToFile(${JSON.stringify(SAMPLE_PNG_B64)}, 'focus-shot.png', 'image/png'));
              focusInput.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt2 }));
              await waitFor(() => modal.querySelectorAll('[data-testid="acp-draft-attachment"]').length === 1);

              const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
              setter.call(focusInput, 'Inspect focus screenshot');
              focusInput.dispatchEvent(new Event('input', { bubbles: true }));
              modal.querySelector('.acp-send-btn').click();

              await waitFor(() => modal.querySelectorAll('[data-testid="acp-message-attachment-image"]').length >= 2);
              const focusSentWithAttachment = modal.querySelectorAll('[data-testid="acp-message-attachment-image"]').length >= 2;

              // Open lightbox from focus modal and press Escape -> lightbox closes, focus modal stays open
              const btns = modal.querySelectorAll('[data-testid="acp-message-attachment-image"]');
              btns[btns.length - 1].click();
              await waitFor(() => document.querySelector('[data-testid="acp-image-lightbox"]'));
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              await waitFor(() => !document.querySelector('[data-testid="acp-image-lightbox"]'));
              const escClosedOnlyLightbox = Boolean(document.querySelector('.acp-focus-modal'));

              // Close focus modal
              modal.querySelector('.ghost-btn').click();
              await waitFor(() => !document.querySelector('.acp-focus-modal'));

              return { dshShowsFallbackNotice, focusSentWithAttachment, escClosedOnlyLightbox };
            })()`);

            expect(focusAndNoticeResult.dshShowsFallbackNotice).toBe(true);
            expect(focusAndNoticeResult.focusSentWithAttachment).toBe(true);
            expect(focusAndNoticeResult.escClosedOnlyLightbox).toBe(true);

            // 4. Right ACP Drawer: attach + send + queue with attachment while running
            const drawerResult = await page.evalJson<{
              drawerHasAttachBtn: boolean;
              drawerQueuedWithAttachment: boolean;
              drawerSentImageAndFile: boolean;
            }>(`(async () => {
              const waitFor = async (fn, timeoutMs = 6000) => {
                const start = Date.now();
                while (Date.now() - start < timeoutMs) {
                  const res = fn();
                  if (res) return res;
                  await new Promise((r) => setTimeout(r, 40));
                }
                throw new Error('waitFor timed out');
              };
              const b64ToFile = (b64, name, type) => {
                const bin = atob(b64);
                const bytes = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
                return new File([bytes], name, { type });
              };

              document.querySelector('[data-testid="hud-agent-trigger"]').click();
              const drawer = await waitFor(() => document.querySelector('.acp-drawer'));
              const drawerHasAttachBtn = Boolean(drawer.querySelector('[data-testid="acp-attach-btn"]'));

              const drawerInput = drawer.querySelector('.acp-composer-input');
              const dt = new DataTransfer();
              dt.items.add(b64ToFile(${JSON.stringify(SAMPLE_PNG_B64)}, 'drawer-shot.png', 'image/png'));
              drawerInput.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
              await waitFor(() => drawer.querySelectorAll('[data-testid="acp-draft-attachment"]').length === 1);
              drawer.querySelector('.acp-send-btn').click();

              // Immediately queue a second message with a file while turn 1 is still running
              const fileInput = drawer.querySelector('[data-testid="acp-attach-file-input"]');
              const fileDt = new DataTransfer();
              fileDt.items.add(new File(['queued data'], 'queued.txt', { type: 'text/plain' }));
              Object.defineProperty(fileInput, 'files', { value: fileDt.files, configurable: true });
              fileInput.dispatchEvent(new Event('change', { bubbles: true }));
              await waitFor(() => drawer.querySelectorAll('[data-testid="acp-draft-attachment"]').length === 1);
              drawer.querySelector('.acp-send-btn').click();

              const queuedBadge = await waitFor(() =>
                drawer.querySelector('[data-testid="acp-queue-attachments"]') ||
                drawer.querySelector('[data-testid="acp-message-attachment-file"]'),
              );
              const drawerQueuedWithAttachment = Boolean(queuedBadge);

              // Wait until both image & queued file appear in the drawer timeline
              await waitFor(() =>
                drawer.querySelectorAll('[data-testid="acp-message-attachment-image"]').length >= 1 &&
                drawer.querySelectorAll('[data-testid="acp-message-attachment-file"]').length >= 1,
              );
              const drawerSentImageAndFile = true;

              return { drawerHasAttachBtn, drawerQueuedWithAttachment, drawerSentImageAndFile };
            })()`);

            expect(drawerResult.drawerHasAttachBtn).toBe(true);
            expect(drawerResult.drawerQueuedWithAttachment).toBe(true);
            expect(drawerResult.drawerSentImageAndFile).toBe(true);

            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    45000,
  );
});
