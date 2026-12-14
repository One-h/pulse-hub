export interface DuplicateTypeOccurrence {
  name: string;
  kind: 'interface' | 'type';
  file: string;
  line: number;
}

export interface DuplicateTypeEntry {
  name: string;
  occurrences: DuplicateTypeOccurrence[];
}

export interface DuplicateTypeExportsEvaluation {
  ok: boolean;
  srcExists: boolean;
  scannedFiles: number;
  exportedCount: number;
  duplicates: DuplicateTypeEntry[];
}

export declare function evaluateDuplicateTypeExports(
  repoRoot: string,
): DuplicateTypeExportsEvaluation;
export declare function runCheckDuplicateExportsCli(
  argv?: string[],
  defaultRoot?: string,
): number;
