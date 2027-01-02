import type {
  StorageCompactOptionsDto,
  StorageCompactResultDto,
  StorageStatsDto,
} from '@contracts';

const DEFAULT_PREVIEW_DB_BYTES = 142 * 1024 * 1024;
const DEFAULT_PREVIEW_WAL_BYTES = 5 * 1024 * 1024;
const DEFAULT_PREVIEW_TOOL_COUNT = 19_747;
const DEFAULT_PREVIEW_OVERSIZED_COUNT = 549;
const DEFAULT_PREVIEW_RECLAIMABLE_BYTES = 15 * 1024 * 1024;
const DEFAULT_PREVIEW_DEEP_COUNT = 19_198;
const DEFAULT_PREVIEW_DEEP_RECLAIMABLE_BYTES = 96 * 1024 * 1024;
const DEFAULT_PREVIEW_ARCHIVE_DAYS = 7;

function createDefaultPreviewStorageStats(): StorageStatsDto {
  return {
    dbBytes: DEFAULT_PREVIEW_DB_BYTES,
    walBytes: DEFAULT_PREVIEW_WAL_BYTES,
    totalBytes: DEFAULT_PREVIEW_DB_BYTES + DEFAULT_PREVIEW_WAL_BYTES,
    toolItemCount: DEFAULT_PREVIEW_TOOL_COUNT,
    oversizedToolItemCount: DEFAULT_PREVIEW_OVERSIZED_COUNT,
    estimatedReclaimableBytes: DEFAULT_PREVIEW_RECLAIMABLE_BYTES,
    deepCompactToolItemCount: DEFAULT_PREVIEW_DEEP_COUNT,
    deepEstimatedReclaimableBytes: DEFAULT_PREVIEW_DEEP_RECLAIMABLE_BYTES,
    archiveOlderThanDays: DEFAULT_PREVIEW_ARCHIVE_DAYS,
  };
}

let previewStorageStats: StorageStatsDto = createDefaultPreviewStorageStats();

export function resetPreviewStorageStats(): void {
  previewStorageStats = createDefaultPreviewStorageStats();
}

export function previewGetStorageStats(): StorageStatsDto {
  return { ...previewStorageStats };
}

export function previewCompactToolHistory(
  options?: StorageCompactOptionsDto,
): StorageCompactResultDto {
  const mode = options?.mode ?? 'oversized_only';
  const beforeBytes = previewStorageStats.totalBytes;

  if (mode === 'deep_archived') {
    const trimmedToolItems = previewStorageStats.deepCompactToolItemCount ?? 0;
    const deepReclaimable = previewStorageStats.deepEstimatedReclaimableBytes ?? 0;
    const reclaimedBytes =
      trimmedToolItems > 0 ? deepReclaimable + previewStorageStats.walBytes : 0;
    const afterBytes = Math.max(0, beforeBytes - reclaimedBytes);

    previewStorageStats = {
      dbBytes: afterBytes,
      walBytes: 0,
      totalBytes: afterBytes,
      toolItemCount: previewStorageStats.toolItemCount,
      oversizedToolItemCount: 0,
      estimatedReclaimableBytes: 0,
      deepCompactToolItemCount: 0,
      deepEstimatedReclaimableBytes: 0,
      archiveOlderThanDays: previewStorageStats.archiveOlderThanDays ?? DEFAULT_PREVIEW_ARCHIVE_DAYS,
    };

    return {
      trimmedToolItems,
      beforeBytes,
      afterBytes,
      reclaimedBytes,
      mode,
    };
  }

  const trimmedToolItems = previewStorageStats.oversizedToolItemCount;
  const reclaimedBytes =
    trimmedToolItems > 0
      ? previewStorageStats.estimatedReclaimableBytes + previewStorageStats.walBytes
      : 0;
  const afterBytes = Math.max(0, beforeBytes - reclaimedBytes);
  const remainingDeepCount = Math.max(
    0,
    (previewStorageStats.deepCompactToolItemCount ?? 0) - trimmedToolItems,
  );
  const remainingDeepBytes = Math.max(
    0,
    (previewStorageStats.deepEstimatedReclaimableBytes ?? 0) -
      previewStorageStats.estimatedReclaimableBytes,
  );

  previewStorageStats = {
    dbBytes: afterBytes,
    walBytes: 0,
    totalBytes: afterBytes,
    toolItemCount: previewStorageStats.toolItemCount,
    oversizedToolItemCount: 0,
    estimatedReclaimableBytes: 0,
    deepCompactToolItemCount: remainingDeepCount,
    deepEstimatedReclaimableBytes: remainingDeepBytes,
    archiveOlderThanDays: previewStorageStats.archiveOlderThanDays ?? DEFAULT_PREVIEW_ARCHIVE_DAYS,
  };

  return {
    trimmedToolItems,
    beforeBytes,
    afterBytes,
    reclaimedBytes,
    mode,
  };
}
