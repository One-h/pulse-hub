import { useCallback, useEffect, useRef, useState } from 'react';

export type ConfirmModalTone = 'default' | 'danger';

export interface ConfirmDialogOptions {
  title: string;
  message: string;
  detail?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  busyLabel?: string;
  tone?: ConfirmModalTone;
  onConfirm: () => Promise<void> | void;
}

export interface ActiveConfirmDialog extends ConfirmDialogOptions {
  id: number;
}

export type RequestConfirmFn = (options: ConfirmDialogOptions) => Promise<boolean>;

export function useConfirmDialog() {
  const [dialog, setDialog] = useState<ActiveConfirmDialog | null>(null);
  const [busy, setBusy] = useState(false);

  const dialogRef = useRef<ActiveConfirmDialog | null>(null);
  const busyRef = useRef(false);
  const seqRef = useRef(0);
  const resolverRef = useRef<((confirmed: boolean) => void) | null>(null);

  const resolvePending = useCallback((confirmed: boolean) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    if (resolve) {
      resolve(confirmed);
    }
  }, []);

  const requestConfirm = useCallback<RequestConfirmFn>(
    (options) => {
      if (busyRef.current) {
        return Promise.resolve(false);
      }
      resolvePending(false);
      seqRef.current += 1;
      const next: ActiveConfirmDialog = {
        ...options,
        id: seqRef.current,
      };
      dialogRef.current = next;
      setDialog(next);
      return new Promise<boolean>((resolve) => {
        resolverRef.current = resolve;
      });
    },
    [resolvePending],
  );

  const handleCancel = useCallback(() => {
    if (busyRef.current || !dialogRef.current) {
      return;
    }
    dialogRef.current = null;
    setDialog(null);
    resolvePending(false);
  }, [resolvePending]);

  const handleConfirm = useCallback(async () => {
    const current = dialogRef.current;
    if (!current || busyRef.current) {
      return;
    }
    busyRef.current = true;
    setBusy(true);
    let succeeded = false;
    try {
      await current.onConfirm();
      succeeded = true;
    } finally {
      busyRef.current = false;
      setBusy(false);
      if (dialogRef.current?.id === current.id) {
        dialogRef.current = null;
        setDialog(null);
      }
      resolvePending(succeeded);
    }
  }, [resolvePending]);

  useEffect(() => {
    return () => {
      resolvePending(false);
    };
  }, [resolvePending]);

  return {
    dialog,
    busy,
    requestConfirm,
    handleConfirm,
    handleCancel,
  };
}
