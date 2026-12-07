// Synced with schemas/*.schema.json exported from crates/widget-pkg

export type HitlUrgency = 'silent' | 'normal' | 'attention';
export type HitlResponseKind = 'confirm' | 'choice' | 'form';
export type HitlOptionTone = 'primary' | 'default' | 'danger';
export type HitlFormFieldKind = 'text' | 'select' | 'boolean' | 'number';
export type HitlAskStatus = 'answered' | 'dismissed' | 'timeout';
export type HitlPresentStatus = 'running' | 'success' | 'warning' | 'error';
export type HitlSelectOption = string | { value: string; label: string };

export interface HitlOption {
  id: string;
  label: string;
  tone?: HitlOptionTone;
}

export interface HitlFormField {
  id: string;
  label: string;
  type: HitlFormFieldKind;
  required?: boolean;
  placeholder?: string;
  description?: string;
  defaultValue?: unknown;
  options?: HitlSelectOption[];
  min?: number;
  max?: number;
  step?: number;
}

export interface HitlResponseSpec {
  kind: HitlResponseKind;
  options: HitlOption[];
  fields: HitlFormField[];
  allowComment: boolean;
  submitLabel?: string;
  cancelLabel?: string;
}

export interface HitlAskRequest {
  title: string;
  sourceAgent?: string;
  urgency?: HitlUrgency;
  timeoutSec?: number;
  body?: Record<string, unknown>;
  response?: HitlResponseSpec;
}

export interface HitlAskResult {
  requestId: string;
  status: HitlAskStatus;
  choice?: string;
  values: Record<string, unknown>;
  comment?: string;
  answeredAt: string;
}

export interface HitlAskCard {
  requestId: string;
  title: string;
  sourceAgent: string;
  urgency: HitlUrgency;
  timeoutSec: number;
  body: Record<string, unknown>;
  response: HitlResponseSpec;
  createdAt: number;
  expiresAt: number;
}

export interface HitlPresentRequest {
  cardId?: string;
  title: string;
  sourceAgent?: string;
  status?: HitlPresentStatus;
  urgency?: HitlUrgency;
  dismissible?: boolean;
  body?: Record<string, unknown>;
}

export interface HitlPresentCard {
  cardId: string;
  title: string;
  sourceAgent: string;
  status: HitlPresentStatus;
  urgency: HitlUrgency;
  dismissible: boolean;
  body: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface HitlAskSubmission {
  requestId: string;
  status: HitlAskStatus;
  choice?: string;
  values?: Record<string, unknown>;
  comment?: string;
}

export interface HitlInboxSnapshot {
  pendingAsks: HitlAskCard[];
  ephemeralCards: HitlPresentCard[];
  pendingAskCount: number;
  totalCount: number;
  hasAttention: boolean;
}

export interface HitlClearResult {
  clearedCount: number;
  snapshot: HitlInboxSnapshot;
}
