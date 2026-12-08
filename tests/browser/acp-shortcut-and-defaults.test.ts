import { describe, expect } from 'vitest';
import { browserIt } from '../helpers/browserTestHarness';
import { withHeadlessPage, withViteTestServer } from '../helpers/headlessChrome';

describe('L3: ACP New Session Shortcut (Cmd/Ctrl+N) & Remembered Create Defaults (Issue #250)', () => {
  browserIt(
    'opens/toggles ACP form via Cmd+N with shortcut badge, creates on Enter, remembers all defaults across reloads, isolates per-engine models, and syncs card switches with 0 errors',
    async () => {
      await withViteTestServer(async (baseUrl) => {
        await withHeadlessPage(
          async (page) => {
            await page.navigate(baseUrl, { waitAfterLoadMs: 700 });

            // 1. Trigger Cmd+N -> Add Card popover opens, shows shortcut badge, and auto-focuses ACP form
            const openedViaShortcut = await page.evalJson<{
              popoverOpen: boolean;
              badgeText: string;
              focusedInsideAcpForm: boolean;
              activeTestId: string | null;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              window.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'n',
                code: 'KeyN',
                metaKey: true,
                bubbles: true,
                cancelable: true,
              }));
              await sleep(120);
              const popover = document.querySelector('.add-card-popover');
              const badge = document.querySelector('[data-testid="add-acp-shortcut-badge"]');
              const active = document.activeElement;
              return {
                popoverOpen: Boolean(popover),
                badgeText: badge?.textContent?.trim() ?? '',
                focusedInsideAcpForm: Boolean(active && active.closest('.add-card-acp-section')),
                activeTestId: active?.getAttribute?.('data-testid') ?? null,
              };
            })()`);

            expect(openedViaShortcut.popoverOpen).toBe(true);
            expect(['⌘N', 'Ctrl+N']).toContain(openedViaShortcut.badgeText);
            expect(openedViaShortcut.focusedInsideAcpForm).toBe(true);

            // 2. Pressing Cmd+N again cleanly toggles closed, and Cmd+K opens exclusively with shortcut hint
            const toggleAndPalette = await page.evalJson<{
              closedOnSecondPress: boolean;
              reopenedViaCtrlN: boolean;
              closedWhenPaletteOpens: boolean;
              paletteHasNewSessionShortcut: string;
              paletteClosed: boolean;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              window.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'n',
                code: 'KeyN',
                metaKey: true,
                bubbles: true,
                cancelable: true,
              }));
              await sleep(80);
              const closedOnSecondPress = !document.querySelector('.add-card-popover');

              // Re-open with Ctrl+N
              window.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'n',
                code: 'KeyN',
                ctrlKey: true,
                bubbles: true,
                cancelable: true,
              }));
              await sleep(100);
              const reopenedViaCtrlN = Boolean(document.querySelector('.add-card-popover'));

              // Press Cmd+K while add-card is open -> closes add-card and opens Command Palette cleanly
              window.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'k',
                code: 'KeyK',
                metaKey: true,
                bubbles: true,
                cancelable: true,
              }));
              await sleep(120);
              const closedWhenPaletteOpens =
                !document.querySelector('.add-card-popover') &&
                Boolean(document.querySelector('[data-testid="command-palette-modal"]'));
              const input = document.querySelector('[data-testid="command-palette-input"]');
              if (input) {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(input, 'new session');
                input.dispatchEvent(new Event('input', { bubbles: true }));
              }
              await sleep(80);
              const newSessionItem = document.querySelector('[data-item-id="action:new-acp-session"]');
              const paletteHasNewSessionShortcut =
                newSessionItem?.querySelector('.command-palette-kbd')?.textContent?.trim() ?? '';

              // Close Command Palette with Cmd+K
              window.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'k',
                code: 'KeyK',
                metaKey: true,
                bubbles: true,
                cancelable: true,
              }));
              await sleep(80);
              const paletteClosed = !document.querySelector('[data-testid="command-palette-modal"]');
              return {
                closedOnSecondPress,
                reopenedViaCtrlN,
                closedWhenPaletteOpens,
                paletteHasNewSessionShortcut,
                paletteClosed,
              };
            })()`);

            expect(toggleAndPalette.closedOnSecondPress).toBe(true);
            expect(toggleAndPalette.reopenedViaCtrlN).toBe(true);
            expect(toggleAndPalette.closedWhenPaletteOpens).toBe(true);
            expect(['⌘N', 'Ctrl+N']).toContain(toggleAndPalette.paletteHasNewSessionShortcut);
            expect(toggleAndPalette.paletteClosed).toBe(true);

            // 3. Open via Cmd+N, configure Codex + custom cwd + model + thoughtLevel + auto_session + autoDeliver ON, submit
            const createdCodex = await page.evalJson<{
              codexCardId: string;
              cardEngine: string | null;
              cardCwd: string | null;
              cardModel: string;
              cardThoughtLevel: string;
              cardAutoSessionActive: string | null;
              cardAutoDeliverActive: string | null;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const setInput = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
              };
              const setSelect = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };

              window.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'n',
                code: 'KeyN',
                metaKey: true,
                bubbles: true,
                cancelable: true,
              }));
              await sleep(100);

              document.querySelector('[data-engine-id="codex"]').click();
              await sleep(50);
              setInput(document.querySelector('[data-testid="acp-cwd-input"]'), '/tmp/projects/shortcut-codex');
              setSelect(document.querySelector('[data-testid="add-acp-model-select"]'), 'gpt-5.4-mini');
              setSelect(document.querySelector('[data-testid="add-acp-thought-level-select"]'), 'high');
              document.querySelector('[data-testid="add-acp-perm-mode-auto_session"]').click();
              const autoToggle = document.querySelector('[data-testid="add-acp-auto-deliver-toggle"]');
              if (autoToggle?.getAttribute('data-active') !== 'true') {
                autoToggle.click();
              }
              await sleep(40);
              document.querySelector('.add-card-acp-section button[type="submit"]').click();
              await sleep(160);

              const card = document.querySelector('.acp-session-card[data-acp-engine="codex"]');
              return {
                codexCardId: card?.getAttribute('data-session-id') ?? '',
                cardEngine: card?.getAttribute('data-acp-engine') ?? null,
                cardCwd: card?.querySelector('[data-testid="acp-cwd-copy-btn"]')?.getAttribute('data-cwd') ?? null,
                cardModel: card?.querySelector('[data-testid="acp-model-select"]')?.value ?? '',
                cardThoughtLevel: card?.querySelector('[data-testid="acp-thought-level-select"]')?.value ?? '',
                cardAutoSessionActive:
                  card?.querySelector('[data-testid="acp-perm-mode-auto_session"]')?.getAttribute('data-active') ?? null,
                cardAutoDeliverActive:
                  card?.querySelector('[data-testid="acp-auto-deliver-toggle"]')?.getAttribute('data-active') ?? null,
              };
            })()`);

            expect(createdCodex.codexCardId).not.toBe('');
            expect(createdCodex.cardEngine).toBe('codex');
            expect(createdCodex.cardCwd).toBe('/tmp/projects/shortcut-codex');
            expect(createdCodex.cardModel).toBe('gpt-5.4-mini');
            expect(createdCodex.cardThoughtLevel).toBe('high');
            expect(createdCodex.cardAutoSessionActive).toBe('true');
            expect(createdCodex.cardAutoDeliverActive).toBe('true');

            // 4. Reload page, press Cmd+N, verify ALL fields are remembered and engine switching isolates models
            await page.reload({ waitAfterLoadMs: 700 });

            const recalledAfterReload = await page.evalJson<{
              selectedEngine: string | null;
              cwdValue: string;
              modelValue: string;
              thoughtValue: string;
              permAutoActive: string | null;
              autoDeliverActive: string | null;
              claudeModelAfterSwitch: string;
              claudeThoughtAfterSwitch: string;
              agyHasModelRow: boolean;
              codexRestoredModel: string;
              codexRestoredThought: string;
              cardsAfterEnterSubmit: number;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              window.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'n',
                code: 'KeyN',
                metaKey: true,
                bubbles: true,
                cancelable: true,
              }));
              await sleep(120);

              const selectedEngine =
                document.querySelector('.add-card-acp-engine-chip.is-selected')?.getAttribute('data-engine-id') ?? null;
              const cwdValue = document.querySelector('[data-testid="acp-cwd-input"]')?.value ?? '';
              const modelValue = document.querySelector('[data-testid="add-acp-model-select"]')?.value ?? '';
              const thoughtValue =
                document.querySelector('[data-testid="add-acp-thought-level-select"]')?.value ?? '';
              const permAutoActive =
                document.querySelector('[data-testid="add-acp-perm-mode-auto_session"]')?.getAttribute('data-active') ?? null;
              const autoDeliverActive =
                document.querySelector('[data-testid="add-acp-auto-deliver-toggle"]')?.getAttribute('data-active') ?? null;

              // Switch to Claude -> must NOT inherit Codex's gpt-5.4-mini or high
              document.querySelector('[data-engine-id="claude"]').click();
              await sleep(60);
              const claudeModelAfterSwitch =
                document.querySelector('[data-testid="add-acp-model-select"]')?.value ?? '';
              const claudeThoughtAfterSwitch =
                document.querySelector('[data-testid="add-acp-thought-level-select"]')?.value ?? '';

              // Switch to AGY -> no model/thought row shown
              document.querySelector('[data-engine-id="agy"]').click();
              await sleep(60);
              const agyHasModelRow = Boolean(document.querySelector('[data-testid="add-acp-model-row"]'));

              // Switch back to Codex -> restores remembered Codex model + thoughtLevel
              document.querySelector('[data-engine-id="codex"]').click();
              await sleep(60);
              const codexRestoredModel =
                document.querySelector('[data-testid="add-acp-model-select"]')?.value ?? '';
              const codexRestoredThought =
                document.querySelector('[data-testid="add-acp-thought-level-select"]')?.value ?? '';

              // Close popover, then re-open with Cmd+N and press Enter directly on the auto-focused input
              window.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'n',
                code: 'KeyN',
                metaKey: true,
                bubbles: true,
                cancelable: true,
              }));
              await sleep(80);
              window.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'n',
                code: 'KeyN',
                metaKey: true,
                bubbles: true,
                cancelable: true,
              }));
              await sleep(100);
              const focusedForm = document.activeElement?.closest('form');
              if (focusedForm) {
                focusedForm.requestSubmit();
              }
              await sleep(160);
              const cardsAfterEnterSubmit = document.querySelectorAll('.acp-session-card[data-acp-engine="codex"]').length;

              return {
                selectedEngine,
                cwdValue,
                modelValue,
                thoughtValue,
                permAutoActive,
                autoDeliverActive,
                claudeModelAfterSwitch,
                claudeThoughtAfterSwitch,
                agyHasModelRow,
                codexRestoredModel,
                codexRestoredThought,
                cardsAfterEnterSubmit,
              };
            })()`);

            expect(recalledAfterReload.selectedEngine).toBe('codex');
            expect(recalledAfterReload.cwdValue).toBe('/tmp/projects/shortcut-codex');
            expect(recalledAfterReload.modelValue).toBe('gpt-5.4-mini');
            expect(recalledAfterReload.thoughtValue).toBe('high');
            expect(recalledAfterReload.permAutoActive).toBe('true');
            expect(recalledAfterReload.autoDeliverActive).toBe('true');
            expect(recalledAfterReload.claudeModelAfterSwitch).toBe('');
            expect(recalledAfterReload.claudeThoughtAfterSwitch).toBe('');
            expect(recalledAfterReload.agyHasModelRow).toBe(false);
            expect(recalledAfterReload.codexRestoredModel).toBe('gpt-5.4-mini');
            expect(recalledAfterReload.codexRestoredThought).toBe('high');
            expect(recalledAfterReload.cardsAfterEnterSubmit).toBe(2);

            // 5. Switch model & thoughtLevel on the existing Codex card -> verify Cmd+N form picks up the updated preferences
            const syncedFromCardSwitch = await page.evalJson<{
              notHijackedInCardInput: boolean;
              updatedModelInForm: string;
              updatedThoughtInForm: string;
            }>(`(async () => {
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const setSelect = (el, val) => {
                const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
                setter.call(el, val);
                el.dispatchEvent(new Event('change', { bubbles: true }));
              };

              const card = document.querySelector('[data-session-id="' + ${JSON.stringify(createdCodex.codexCardId)} + '"]');
              setSelect(card.querySelector('[data-testid="acp-model-select"]'), 'gpt-5.4');
              setSelect(card.querySelector('[data-testid="acp-thought-level-select"]'), 'xhigh');
              await sleep(80);

              // While focused in the card composer textarea, Cmd+N must NOT hijack input
              const textarea = card.querySelector('textarea');
              textarea.focus();
              textarea.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'n',
                code: 'KeyN',
                metaKey: true,
                bubbles: true,
                cancelable: true,
              }));
              await sleep(80);
              const notHijackedInCardInput = !document.querySelector('.add-card-popover');

              // Blur textarea, then trigger Cmd+N -> form should reflect gpt-5.4 and xhigh
              textarea.blur();
              await sleep(40);
              window.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'n',
                code: 'KeyN',
                metaKey: true,
                bubbles: true,
                cancelable: true,
              }));
              await sleep(100);

              return {
                notHijackedInCardInput,
                updatedModelInForm: document.querySelector('[data-testid="add-acp-model-select"]')?.value ?? '',
                updatedThoughtInForm:
                  document.querySelector('[data-testid="add-acp-thought-level-select"]')?.value ?? '',
              };
            })()`);

            expect(syncedFromCardSwitch.notHijackedInCardInput).toBe(true);
            expect(syncedFromCardSwitch.updatedModelInForm).toBe('gpt-5.4');
            expect(syncedFromCardSwitch.updatedThoughtInForm).toBe('xhigh');
            expect(page.errors).toEqual([]);
          },
          { viewport: { width: 1440, height: 900 } },
        );
      });
    },
    45000,
  );
});
