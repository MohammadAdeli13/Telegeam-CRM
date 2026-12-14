import { STATUS_ICONS, type StatusIconKey } from './status-icon-map';

/**
 * The renderer for `status-icon-map`'s shapes. Decorative by contract: the badge
 * text is the accessible name, the glyph only differentiates states.
 * `data-status-icon` is the test/audit hook, and it is the stable identifier the
 * F2 lanes assert against.
 */
export function StatusIcon({ statusKey, className }: { statusKey: StatusIconKey; className?: string }) {
  const Icon = STATUS_ICONS[statusKey];
  return (
    <span data-status-icon={statusKey} aria-hidden="true" className="inline-flex shrink-0">
      <Icon className={className ?? 'size-4'} strokeWidth={1.75} aria-hidden="true" />
    </span>
  );
}
