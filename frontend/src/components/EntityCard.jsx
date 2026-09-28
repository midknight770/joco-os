import React from 'react';

/**
 * Telemetry card: the OpenChamber "Session" list grammar applied per entity —
 * muted label on the left, tabular value on the right, thin bars for rates,
 * one accent strip per card. Dense by design: every line is a stat.
 */
export default function EntityCard({
  accent = 'var(--jo-primary)',
  title,
  id,
  subtitle,
  badges = [],
  stats = [],
  media = null,
  mediaAlt = '',
  actions = [],
  onTitleClick,
}) {
  return (
    <div
      className="jo-card"
      style={{
        padding: 0,
        overflow: 'hidden',
        display: 'flex',
        borderLeft: `3px solid ${accent}`,
      }}
    >
      <div style={{ flex: 1, minWidth: 0, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
        {/* header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <span
            className="jo-mono"
            onClick={onTitleClick}
            style={{
              fontSize: '13px',
              fontWeight: 600,
              color: 'var(--jo-fg-strong)',
              letterSpacing: '0.02em',
              cursor: onTitleClick ? 'pointer' : 'default',
            }}
          >
            {title}
          </span>
          {id != null && (
            <span className="jo-mono" style={{ fontSize: '10px', color: 'var(--jo-faint)' }}>#{id}</span>
          )}
          <span style={{ marginLeft: 'auto', display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
            {badges.map((b) => (
              <span
                key={b.label}
                className="jo-badge"
                style={{ color: b.color || 'var(--jo-muted)', background: b.bg || 'var(--jo-surface-2)' }}
              >
                {b.label}
              </span>
            ))}
          </span>
        </div>

        {subtitle && (
          <div style={{ fontSize: '10.5px', color: 'var(--jo-faint)' }}>{subtitle}</div>
        )}

        {/* telemetry list — label left, value right (OpenChamber grammar) */}
        {stats.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', borderTop: '1px solid var(--jo-border)', marginTop: '1px' }}>
            {stats.map((s) => (
              <div
                key={s.label}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '3px 0',
                  borderBottom: '1px solid color-mix(in srgb, var(--jo-border) 55%, transparent)',
                  fontSize: '11.5px',
                }}
              >
                <span className="jo-k" style={{ minWidth: '88px' }}>{s.label}</span>
                {s.bar != null ? (
                  <>
                    <span className="jo-bar" style={{ flex: 1, margin: 0 }}>
                      <i style={{ width: `${Math.max(0, Math.min(100, s.bar))}%`, background: s.barColor || accent }} />
                    </span>
                    <span className="jo-v" style={{ color: s.color }}>{s.value ?? '—'}</span>
                  </>
                ) : (
                  <span
                    className={s.mono ? 'jo-mono jo-v' : 'jo-v'}
                    style={{
                      marginLeft: 'auto',
                      textAlign: 'right',
                      color: s.color || 'var(--jo-fg)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      maxWidth: '62%',
                    }}
                  >
                    {s.value ?? '—'}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}

        {actions.length > 0 && (
          <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap', marginTop: '2px' }}>
            {actions.map((a) => (
              <a
                key={a.label}
                href={a.href || undefined}
                target={a.href ? '_blank' : undefined}
                rel={a.href ? 'noopener noreferrer' : undefined}
                onClick={a.onClick}
                className="jo-btn jo-btn-ghost"
                style={{
                  fontSize: '10px',
                  padding: '3px 8px',
                  textDecoration: 'none',
                  color: a.color || 'var(--jo-muted)',
                  cursor: 'pointer',
                }}
              >
                {a.icon && <a.icon size={11} strokeWidth={1.75} />}
                {a.label}
              </a>
            ))}
          </div>
        )}
      </div>

      {media && (
        <div
          style={{
            width: '124px',
            flexShrink: 0,
            borderLeft: '1px solid var(--jo-border)',
            position: 'relative',
            backgroundColor: 'var(--jo-surface-2)',
            overflow: 'hidden',
            minHeight: '120px',
          }}
        >
          <img
            src={typeof media === 'string' ? media : media.url}
            alt={mediaAlt}
            loading="lazy"
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              display: 'block',
              filter: 'saturate(0.85) brightness(0.92)',
            }}
          />
          {/* blend the tile into the card instead of a hard seam */}
          <span
            style={{
              position: 'absolute',
              inset: 0,
              pointerEvents: 'none',
              background:
                'linear-gradient(90deg, color-mix(in srgb, var(--jo-surface) 92%, transparent) 0%, transparent 34%)',
            }}
          />
          {typeof media === 'object' && media.px != null && (
            <span
              style={{
                position: 'absolute',
                left: `${(media.px / (media.size || 256)) * 100}%`,
                top: `${(media.py / (media.size || 256)) * 100}%`,
                transform: 'translate(-50%,-50%)',
                width: '9px',
                height: '9px',
                borderRadius: '50%',
                background: accent,
                border: '2px solid var(--jo-fg-strong)',
                boxShadow: '0 0 0 2px rgba(0,0,0,0.45)',
              }}
            />
          )}
          <span
            style={{
              position: 'absolute',
              right: '6px',
              bottom: '4px',
              fontSize: '8px',
              color: 'var(--jo-muted)',
              background: 'rgba(16,15,15,0.7)',
              borderRadius: '4px',
              padding: '1px 4px',
            }}
          >
            dark · {media.zoom || 15}
          </span>
        </div>
      )}
    </div>
  );
}
