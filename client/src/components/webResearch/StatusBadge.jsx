import React from 'react';
import { CheckCircle2, AlertTriangle, XCircle, HelpCircle } from 'lucide-react';

const STATUS_META = {
  FOUND: {
    label: 'Found',
    classes:
      'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60',
    icon: CheckCircle2
  },
  PARTIALLY_FOUND: {
    label: 'Partially Found',
    classes:
      'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60',
    icon: AlertTriangle
  },
  NOT_FOUND: {
    label: 'Not Found',
    classes:
      'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800/60',
    icon: XCircle
  },
  UNABLE_TO_VERIFY: {
    label: 'Unable to Verify',
    classes:
      'bg-gray-100 dark:bg-gray-800/80 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700',
    icon: HelpCircle
  }
};

export default function StatusBadge({ status, compact = false }) {
  const meta = STATUS_META[status] || STATUS_META.UNABLE_TO_VERIFY;
  const Icon = meta.icon;

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border font-medium ${meta.classes} ${
        compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
      }`}
    >
      <Icon size={compact ? 11 : 13} className="shrink-0" />
      <span>{meta.label}</span>
    </span>
  );
}
