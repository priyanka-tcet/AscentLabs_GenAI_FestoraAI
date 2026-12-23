import { useEffect } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { Button } from './ui';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  destructive = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <div
        className="animate-backdrop-in absolute inset-0 bg-[#030510]/80 backdrop-blur-md"
        onClick={onCancel}
        aria-hidden="true"
      />
      <div className="glass-surface-strong animate-scale-in relative z-10 w-full max-w-md overflow-hidden rounded-2xl p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div
              className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${
                destructive
                  ? 'border-rose-400/35 bg-rose-500/15 text-rose-200'
                  : 'border-[#8B5CF6]/35 bg-[#8B5CF6]/15 text-[#C4B5FD]'
              }`}
            >
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2
                id="confirm-dialog-title"
                className="text-base font-semibold text-[#F8FAFC]"
              >
                {title}
              </h2>
              <p className="mt-1.5 text-sm leading-relaxed text-[#94A3B8]">
                {description}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close dialog"
            className="rounded-lg p-1.5 text-[#94A3B8] transition-colors hover:bg-white/[0.08] hover:text-[#F8FAFC]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <Button variant="secondary" size="md" onClick={onCancel}>
            {cancelLabel}
          </Button>
          <button
            type="button"
            onClick={onConfirm}
            className={`inline-flex min-h-[42px] items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold transition-all active:scale-[0.985] ${
              destructive
                ? 'border border-rose-400/40 bg-rose-500/90 text-white hover:bg-rose-500'
                : 'brand-gradient-bg border border-white/15 text-white'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
