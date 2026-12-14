import {
  ACP_CARD_MIN_CONTENT_HEIGHT,
  WIDGET_FRAME_BORDER_PX,
  WIDGET_HEADER_HEIGHT,
  type AcpSessionCardRecord,
  type CardChromeMetrics,
  type RenderedBox,
} from '@contracts';

export function computeAcpCardChrome(): CardChromeMetrics {
  return {
    headerHeight: WIDGET_HEADER_HEIGHT,
    actionBarHeight: 0,
    borderPx: WIDGET_FRAME_BORDER_PX,
  };
}

export function computeAcpCardRenderedBox(
  session: Pick<AcpSessionCardRecord, 'x' | 'y' | 'w' | 'h'>,
): RenderedBox {
  const chrome = computeAcpCardChrome();
  return {
    x: session.x,
    y: session.y,
    width: session.w + chrome.borderPx,
    height:
      Math.max(ACP_CARD_MIN_CONTENT_HEIGHT, session.h) +
      chrome.headerHeight +
      chrome.actionBarHeight +
      chrome.borderPx,
  };
}
