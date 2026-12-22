import { useEffect, useState } from 'react';
import { MapFeature } from '../types';
import { IconSearch } from './Icons';

interface Props {
  open: boolean;
  features: MapFeature[];
  onClose: () => void;
  onSelectFeature: (f: MapFeature) => void;
  onAction: (action: 'toggle-h3' | 'toggle-theme' | 'toggle-report' | 'toggle-route') => void;
}

export function CommandPalette({ open, features, onClose, onSelectFeature, onAction }: Props) {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  if (!open) return null;

  const q = query.trim().toLowerCase();
  const matchedFeatures = features
    .filter(
      (f) =>
        !q ||
        f.featureType.toLowerCase().includes(q) ||
        f.status.toLowerCase().includes(q) ||
        f.h3Index.toLowerCase().includes(q)
    )
    .slice(0, 6);

  const actions = [
    { id: 'toggle-h3' as const, label: 'Toggle H3 Spatial Grid' },
    { id: 'toggle-report' as const, label: 'Drop Observation Pin' },
    { id: 'toggle-route' as const, label: 'Route Corridor Hazard Check' },
    { id: 'toggle-theme' as const, label: 'Switch Dark / Light Map' },
  ].filter((a) => !q || a.label.toLowerCase().includes(q));

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 2000,
        background: 'rgba(0, 0, 0, 0.55)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        paddingTop: '14vh',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="hud-panel"
        style={{
          width: 480,
          borderRadius: 14,
          overflow: 'hidden',
          border: '1px solid var(--border-strong)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '12px 14px',
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <span style={{ color: 'var(--text-muted)', display: 'flex' }}>
            <IconSearch size={15} />
          </span>
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
            }}
            placeholder="Jump to feature, H3 cell, or command..."
            style={{
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: 'var(--text-primary)',
              fontSize: 13.5,
              width: '100%',
            }}
          />
          <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
            ESC
          </span>
        </div>

        <div className="custom-scrollbar" style={{ maxHeight: 320, overflowY: 'auto', padding: 8 }}>
          {actions.length > 0 && (
            <div style={{ marginBottom: 8 }}>
              <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--text-muted)', padding: '4px 8px', textTransform: 'uppercase' }}>
                Actions
              </div>
              {actions.map((a) => (
                <button
                  key={a.id}
                  onClick={() => {
                    onAction(a.id);
                    onClose();
                  }}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--text-primary)',
                    padding: '8px 10px',
                    borderRadius: 8,
                    fontSize: 12.5,
                    cursor: 'pointer',
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--glass-hover)')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  {a.label}
                </button>
              ))}
            </div>
          )}

          {matchedFeatures.length > 0 && (
            <div>
              <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--text-muted)', padding: '4px 8px', textTransform: 'uppercase' }}>
                Road Features
              </div>
              {matchedFeatures.map((f) => (
                <button
                  key={f.id}
                  onClick={() => {
                    onSelectFeature(f);
                    onClose();
                  }}
                  style={{
                    width: '100%',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--text-primary)',
                    padding: '8px 10px',
                    borderRadius: 8,
                    fontSize: 12.5,
                    cursor: 'pointer',
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--glass-hover)')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  <span>
                    {f.featureType} · <span style={{ color: 'var(--text-muted)' }}>{f.status}</span>
                  </span>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {f.h3Index}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

