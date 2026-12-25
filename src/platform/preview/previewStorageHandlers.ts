import type { StorageCompactResultDto, StorageStatsDto } from '@contracts';

const DEFAULT_PREVIEW_DB_BYTES = 42 * 1024 * 1024;
const DEFAULT_PREVIEW_WAL_BYTES = 2 * 1024 * 1024;
const DEFAULT_PREVIEW_TOOL_COUNT = 3_840;
const DEFAULT_PREVIEW_OVERSIZED_COUNT = 128;
const DEFAULT_PREVIEW_RECLAIMABLE_BYTES = 24 * 1024 * 1024;

let previewStorageStats: StorageStatsDto = {
  dbBytes: DEFAULT_PREVIEW_DB_BYTES,
  walBytes: DEFAULT_PREVIEW_WAL_BYTES,
  totalBytes: DEFAULT_PREVIEW_DB_BYTES + DEFAULT_PREVIEW_WAL_BYTES,
  toolItemCount: DEFAULT_PREVIEW_TOOL_COUNT,
  oversizedToolItemCount: DEFAULT_PREVIEW_OVERSIZED_COUNT,
  estimatedReclaimableBytes: DEFAULT_PREVIEW_RECLAIMABLE_BYTES,
};

export function previewGetStorageStats(): StorageStatsDto {
  return { ...previewStorageStats };
}

export function previewCompactToolHistory(): StorageCompactResultDto {
  const beforeBytes = previewStorageStats.totalBytes;
  const trimmedToolItems = previewStorageStats.oversizedToolItemCount;
  const reclaimedBytes =
    trimmedToolItems > 0 ? previewStorageStats.estimatedReclaimableBytes + previewStorageStats.walBytes : 0;
  const afterBytes = Math.max(0, beforeBytes - reclaimedBytes);

  previewStorageStats = {
    dbBytes: afterBytes,
    walBytes: 0,
    totalBytes: afterBytes,
    toolItemCount: previewStorageStats.toolItemCount,
    oversizedToolItemCount: 0,
    estimatedReclaimableBytes: 0,
  };

  return {
    trimmedToolItems,
    beforeBytes,
    afterBytes,
    reclaimedBytes,
  };
}
