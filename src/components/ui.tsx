import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { identiconColors } from '../lib/format';
import { cachedLogo, rememberLogos } from '../lib/holdingsCache';
import { cachedIdentity } from '../lib/identityCache';
import type { LaunchStatus, LaunchSummary } from '../data/ammora';

export function TestnetBadge() {
  return <span className="badge badge-testnet">GIWA Sepolia Testnet</span>;
}

export function StatusBadge({ status, quarantined }: { status: LaunchStatus; quarantined?: boolean }) {
  if (quarantined) return <span className="badge badge-danger">Quarantined config</span>;
  const map: Record<LaunchStatus, { label: string; cls: string }> = {
    ACTIVE: { label: 'Live on curve', cls: 'badge-live' },
    MIGRATION_READY: { label: 'Ready to graduate', cls: 'badge-graduating' },
    MIGRATED: { label: 'Graduated', cls: 'badge-graduated' },
    PENDING: { label: 'Pending', cls: 'badge-muted' },
    FLAGGED: { label: 'Flagged', cls: 'badge-danger' },
    UNKNOWN: { label: 'Status unknown', cls: 'badge-muted' },
  };
  const s = map[status];
  return <span className={`badge ${s.cls}`}>{s.label}</span>;
}

export function TokenAvatar({ launch, size = 56 }: { launch: Pick<LaunchSummary, 'tokenAddress' | 'imageUrl' | 'symbol'>; size?: number }) {
  // Real metadata logo (data-URI / https / ipfs) first; initials only
  // when a logo was never resolved. Resolved logos persist per token,
  // so a source that fails to carry the image this load cannot flip
  // the avatar back to initials.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const persisted = useMemo(() => cachedLogo(launch.tokenAddress), [launch.tokenAddress]);
  // Initials from the persistent identity cache when this copy's
  // symbol read failed — GM, never address glyphs, for a known token.
  const symbol = launch.symbol ?? cachedIdentity(launch.tokenAddress)?.symbol ?? null;
  const imageUrl = launch.imageUrl ?? persisted;
  useEffect(() => {
    if (launch.imageUrl) rememberLogos([launch]);
  }, [launch]);
  if (imageUrl && imageUrl !== failedSrc) {
    return (
      <img
        className="token-avatar"
        src={imageUrl}
        alt={symbol ? `${symbol} logo` : 'Token logo'}
        width={size}
        height={size}
        loading="lazy"
        onError={() => setFailedSrc(imageUrl)}
      />
    );
  }
  const c = identiconColors(launch.tokenAddress);
  return (
    <span
      className="token-avatar token-avatar-fallback"
      style={{ width: size, height: size, background: c.bg, color: c.fg }}
      aria-hidden="true"
    >
      {symbol ? symbol.slice(0, 2).toUpperCase() : c.glyph}
    </span>
  );
}

export function ProgressBar({
  bps,
  label,
  labelText,
  detail,
  pending,
}: {
  bps: number | null;
  label?: string;
  /** Overrides the visible percentage text (e.g. graduated => 100%). */
  labelText?: string;
  /** Secondary line, e.g. remaining WETH to graduation. */
  detail?: string;
  /** Read still in flight: stable skeleton, same height as the real bar. */
  pending?: boolean;
}) {
  if (bps == null && pending) {
    return (
      <div className="progress-wrap" aria-busy="true" aria-label="Loading graduation progress">
        <div className="skeleton skeleton-bar" />
        <span className="progress-label muted">Reading curve progress…</span>
      </div>
    );
  }
  if (bps == null) {
    return (
      <div className="progress-wrap" aria-label="Graduation progress unknown">
        <div className="progress-track progress-unknown" />
        <span className="progress-label muted">Graduation progress unavailable</span>
      </div>
    );
  }
  const pct = Math.min(100, Math.max(0, bps / 100));
  return (
    <div className="progress-wrap">
      <div
        className="progress-track"
        role="progressbar"
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={label ?? 'Graduation progress'}
      >
        <div className="progress-fill" style={{ width: `${pct}%` }} />
      </div>
      <span className="progress-label-row">
        <span className="progress-label progress-pct">{labelText ?? `${pct.toFixed(1)}%`}</span>
        {detail ? <span className="progress-detail">{detail}</span> : null}
      </span>
    </div>
  );
}

export function SkeletonCards({ count = 6 }: { count?: number }) {
  return (
    <div className="card-grid" aria-busy="true" aria-label="Loading launches">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="launch-card skeleton-card">
          <div className="skeleton skeleton-avatar" />
          <div className="skeleton skeleton-line w60" />
          <div className="skeleton skeleton-line w40" />
          <div className="skeleton skeleton-bar" />
        </div>
      ))}
    </div>
  );
}

export function EmptyState({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="state-panel">
      <div className="state-glyph" aria-hidden="true">♠</div>
      <h3>{title}</h3>
      <p>{body}</p>
      {action}
    </div>
  );
}

export function ErrorState({ title, body, onRetry }: { title: string; body: string; onRetry: () => void }) {
  return (
    <div className="state-panel state-error" role="alert">
      <div className="state-glyph" aria-hidden="true">!</div>
      <h3>{title}</h3>
      <p>{body}</p>
      <button type="button" className="btn btn-gold" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

export function GatedButton({ label, hint }: { label: string; hint?: string }) {
  return (
    <div className="gated-wrap">
      <button type="button" className="btn btn-gated" disabled aria-disabled="true">
        {label}
      </button>
      {hint ? <p className="gated-hint">{hint}</p> : null}
    </div>
  );
}
