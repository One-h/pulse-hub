import { describe, expect, it } from 'vitest';
import {
  ACP_MAX_ATTACHMENTS_PER_PROMPT,
  ACP_MAX_FILE_ATTACHMENT_BYTES,
  ACP_MAX_IMAGE_ATTACHMENT_BYTES,
  classifyAttachmentCandidate,
  formatAttachmentSize,
  formatAttachmentValidationError,
  getAttachmentCapabilityNotice,
  isDangerousImageFile,
  isSafeImagePreviewUrl,
  isSafeRasterImageMime,
  validateAttachmentCandidate,
} from '@features/agent/composer/model/acpAttachments';
import { groupTimelineItems } from '@features/agent/timeline/model/acp-timeline/grouping';
import {
  createInitialAcpRuntimeState,
  hydrateRuntimeFromSnapshot,
} from '@features/agent/timeline/model/acp-timeline/hydration';
import {
  appendUserPrompt,
  dequeuePromptAt,
  enqueuePrompt,
} from '@features/agent/timeline/model/acp-timeline/queue';
import { reduceAcpEvent } from '@features/agent/timeline/model/acp-timeline/reducer';
import type { AcpPromptAttachment } from '@contracts';
import { getDictionary } from '@shared/i18n';

const SAMPLE_IMAGE: AcpPromptAttachment = {
  id: 'att-img-1',
  kind: 'image',
  name: 'error-screenshot.png',
  mimeType: 'image/png',
  sizeBytes: 24_576,
  path: '/tmp/managed/acp-1/att-img-1-error-screenshot.png',
  width: 640,
  height: 400,
};

const SAMPLE_FILE: AcpPromptAttachment = {
  id: 'att-file-1',
  kind: 'file',
  name: 'build.log',
  mimeType: 'text/plain',
  sizeBytes: 4_096,
  path: '/tmp/repo/build.log',
};

describe('ACP attachment validation, security & i18n rules (Issue #181)', () => {
  it('allows only safe raster image formats and rejects SVG/HTML XSS vectors', () => {
    expect(isSafeRasterImageMime('image/png')).toBe(true);
    expect(isSafeRasterImageMime('image/jpeg')).toBe(true);
    expect(isSafeRasterImageMime('image/webp')).toBe(true);
    expect(isSafeRasterImageMime('image/gif')).toBe(true);

    expect(isSafeRasterImageMime('image/svg+xml')).toBe(false);
    expect(isSafeRasterImageMime('text/html')).toBe(false);
    expect(isDangerousImageFile('image/svg+xml', 'diagram.svg')).toBe(true);
    expect(isDangerousImageFile('image/png', 'payload.svg')).toBe(true);
    expect(isDangerousImageFile('text/html', 'index.html')).toBe(true);

    expect(isSafeImagePreviewUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isSafeImagePreviewUrl('blob:http://127.0.0.1:5173/abc')).toBe(true);
    expect(isSafeImagePreviewUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(isSafeImagePreviewUrl('data:text/html;base64,PHNjcmlwdD4=')).toBe(false);
    expect(isSafeImagePreviewUrl('javascript:alert(1)')).toBe(false);

    // Pasting SVG as image is rejected
    const svgPaste = validateAttachmentCandidate({
      name: 'xss.svg',
      mimeType: 'image/svg+xml',
      sizeBytes: 512,
      existingCount: 0,
      preferImage: true,
    });
    expect(svgPaste).toEqual({ ok: false, code: 'unsupported_image', name: 'xss.svg' });

    // Attaching HTML as an ordinary code file stays classified as 'file' (never 'image')
    const htmlFile = classifyAttachmentCandidate('text/html', 'page.html', false);
    expect(htmlFile.kind).toBe('file');
    expect(htmlFile.rejectedUnsafeImage).toBe(false);
  });

  it('enforces attachment count, size limits, and empty file checks', () => {
    expect(
      validateAttachmentCandidate({
        name: 'empty.txt',
        mimeType: 'text/plain',
        sizeBytes: 0,
        existingCount: 0,
      }),
    ).toEqual({ ok: false, code: 'empty_file', name: 'empty.txt' });

    expect(
      validateAttachmentCandidate({
        name: 'huge.png',
        mimeType: 'image/png',
        sizeBytes: ACP_MAX_IMAGE_ATTACHMENT_BYTES + 1,
        existingCount: 0,
      }),
    ).toEqual({ ok: false, code: 'image_too_large', name: 'huge.png' });

    expect(
      validateAttachmentCandidate({
        name: 'huge.pdf',
        mimeType: 'application/pdf',
        sizeBytes: ACP_MAX_FILE_ATTACHMENT_BYTES + 1,
        existingCount: 0,
      }),
    ).toEqual({ ok: false, code: 'file_too_large', name: 'huge.pdf' });

    expect(
      validateAttachmentCandidate({
        name: 'ninth.txt',
        mimeType: 'text/plain',
        sizeBytes: 64,
        existingCount: ACP_MAX_ATTACHMENTS_PER_PROMPT,
      }),
    ).toEqual({ ok: false, code: 'too_many', name: 'ninth.txt' });

    expect(formatAttachmentSize(512)).toBe('512 B');
    expect(formatAttachmentSize(2048)).toBe('2.0 KB');
    expect(formatAttachmentSize(2.5 * 1024 * 1024)).toBe('2.5 MB');
  });

  it('provides clear, jargon-free bilingual notices and zero CJK leakage in en-US', () => {
    const zhNotice = getAttachmentCapabilityNotice(
      [SAMPLE_IMAGE],
      { image: false, audio: false, embeddedContext: true },
      'zh-CN',
    );
    const enNotice = getAttachmentCapabilityNotice(
      [SAMPLE_IMAGE],
      { image: false, audio: false, embeddedContext: true },
      'en-US',
    );
    expect(zhNotice).toBeTruthy();
    expect(enNotice).toBeTruthy();
    expect(/[\u4e00-\u9fff]/.test(enNotice ?? '')).toBe(false);

    // No notice when engine supports both image and embeddedContext
    expect(
      getAttachmentCapabilityNotice(
        [SAMPLE_IMAGE, SAMPLE_FILE],
        { image: true, audio: false, embeddedContext: true },
        'en-US',
      ),
    ).toBeNull();

    // Check all validation messages in en-US have no CJK and no internal jargon
    const enDict = getDictionary('en-US').acpSession;
    const allEnStrings = [
      enDict.attachBtnTitle,
      enDict.attachBtnAria,
      enDict.attachDropHint,
      enDict.attachImageFallbackNotice,
      enDict.attachFileFallbackNotice,
      formatAttachmentValidationError({ code: 'too_many', name: 'a.png' }, 'en-US'),
      formatAttachmentValidationError({ code: 'image_too_large', name: 'a.png' }, 'en-US'),
      formatAttachmentValidationError({ code: 'file_too_large', name: 'a.pdf' }, 'en-US'),
      formatAttachmentValidationError({ code: 'unsupported_image', name: 'a.svg' }, 'en-US'),
      formatAttachmentValidationError({ code: 'empty_file', name: 'a.txt' }, 'en-US'),
    ];
    for (const msg of allEnStrings) {
      expect(/[\u4e00-\u9fff]/.test(msg)).toBe(false);
      expect(/\b(ACP|base64|SQLite|resource_link|MIME|IPC)\b/.test(msg)).toBe(false);
    }
  });

  it('preserves attachments through pure-attachment sends, queuing, events, and snapshot hydration', () => {
    // Pure attachment send (empty text)
    let state = createInitialAcpRuntimeState('idle');
    state = appendUserPrompt(state, '', 1000, { attachments: [SAMPLE_IMAGE] });
    expect(state.items).toHaveLength(1);
    expect(state.items[0].kind).toBe('user');
    if (state.items[0].kind === 'user') {
      expect(state.items[0].text).toBe('');
      expect(state.items[0].attachments).toEqual([SAMPLE_IMAGE]);
    }

    // Queueing while running preserves attachments and dequeue aligns indices
    state = enqueuePrompt(state, 'Check log too', null, [SAMPLE_FILE]);
    state = enqueuePrompt(state, '', null, [SAMPLE_IMAGE]);
    expect(state.queuedPrompts).toEqual(['Check log too', '']);
    expect(state.queuedPromptAttachments).toEqual([[SAMPLE_FILE], [SAMPLE_IMAGE]]);

    state = dequeuePromptAt(state, 0);
    expect(state.queuedPrompts).toEqual(['']);
    expect(state.queuedPromptAttachments).toEqual([[SAMPLE_IMAGE]]);

    // Stream event reducer preserves attachments on userPrompt and queueUpdated
    state = reduceAcpEvent(state, {
      sessionId: 'acp-1',
      kind: 'userPrompt',
      promptId: 'p-att-1',
      text: 'Look at this',
      attachments: [SAMPLE_IMAGE, SAMPLE_FILE],
      ts: 2000,
    });
    const grouped = groupTimelineItems(state.items, 'en-US');
    const lastUser = grouped[grouped.length - 1];
    expect(lastUser.kind).toBe('user');
    if (lastUser.kind === 'user') {
      expect(lastUser.attachments).toEqual([SAMPLE_IMAGE, SAMPLE_FILE]);
    }

    // Snapshot hydration recovers persisted attachments cleanly
    const hydrated = hydrateRuntimeFromSnapshot({
      sessionId: 'acp-1',
      status: 'done',
      lastError: null,
      lastSeq: 5,
      items: [
        {
          id: 'u-1',
          kind: 'user',
          text: '',
          attachments: [SAMPLE_IMAGE],
          ts: 100,
        },
      ],
      queuedPrompts: [
        {
          id: 'q-1',
          text: 'Queued with file',
          attachments: [SAMPLE_FILE],
        },
      ],
    });
    expect(hydrated.items[0].kind).toBe('user');
    if (hydrated.items[0].kind === 'user') {
      expect(hydrated.items[0].attachments).toEqual([SAMPLE_IMAGE]);
    }
    expect(hydrated.queuedPromptAttachments).toEqual([[SAMPLE_FILE]]);
  });
});
