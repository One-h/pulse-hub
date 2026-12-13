import { invoke } from '@tauri-apps/api/core';
import type {
  HitlAskResult,
  HitlAskSubmission,
  HitlClearResult,
  HitlInboxSnapshot,
} from '@contracts';
import { TAURI_COMMANDS } from './commands';

export function listHitlCards(): Promise<HitlInboxSnapshot> {
  return invoke<HitlInboxSnapshot>(TAURI_COMMANDS.listHitlCards);
}

export function submitHitlResponse(submission: HitlAskSubmission): Promise<HitlAskResult> {
  return invoke<HitlAskResult>(TAURI_COMMANDS.submitHitlResponse, { submission });
}

export function dismissHitlPresentCard(cardId: string): Promise<boolean> {
  return invoke<boolean>(TAURI_COMMANDS.dismissHitlPresentCard, { cardId });
}

export function clearCompletedPresentCards(): Promise<HitlClearResult> {
  return invoke<HitlClearResult>(TAURI_COMMANDS.clearCompletedPresentCards);
}

export function clearAllPresentCards(): Promise<HitlClearResult> {
  return invoke<HitlClearResult>(TAURI_COMMANDS.clearAllPresentCards);
}
