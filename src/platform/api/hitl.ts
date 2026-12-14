import { invokeTransport } from '../runtime';
import type {
  HitlAskResult,
  HitlAskSubmission,
  HitlClearResult,
  HitlInboxSnapshot,
} from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function listHitlCards(): Promise<HitlInboxSnapshot> {
  return invokeTransport(TAURI_COMMANDS.listHitlCards);
}

export function submitHitlResponse(submission: HitlAskSubmission): Promise<HitlAskResult> {
  return invokeTransport(TAURI_COMMANDS.submitHitlResponse, { submission });
}

export function dismissHitlPresentCard(cardId: string): Promise<boolean> {
  return invokeTransport(TAURI_COMMANDS.dismissHitlPresentCard, { cardId });
}

export function clearCompletedPresentCards(): Promise<HitlClearResult> {
  return invokeTransport(TAURI_COMMANDS.clearCompletedPresentCards);
}

export function clearAllPresentCards(): Promise<HitlClearResult> {
  return invokeTransport(TAURI_COMMANDS.clearAllPresentCards);
}
