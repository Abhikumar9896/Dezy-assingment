import { HistoryEntry, MapFeature } from '../types';
import { FeatureSvgIcon } from './Icons';

interface Props {
  feature: MapFeature;
  history: HistoryEntry[];
  label: string;
  accentColor: string;
  onClose: () => void;
}

export function FeatureInspector({ feature, history, label, accentColor, onClose }: Props) {
  const statusColors =
    feature.status === 'CONFIRMED'
      ? { bg: 'rgba(16, 185, 129, 0.14)', text: '#34d399', border: 'rgba(16, 185, 129, 0.3)' }
      : feature.status === 'CANDIDATE'
      ? { bg: 'rgba(245, 158, 11, 0.14)', text: '#fbbf24', border: 'rgba(245, 158, 11, 0.3)' }
      : { bg: 'rgba(113, 113, 122, 0.16)', text: '#a1a1aa', border: 'rgba(113, 113, 122, 0.3)' };

  return (
    <div
      className="hud-panel custom-scrollbar"
      style={{
        borderRadius: 14,
        padding: 16,
        maxHeight: '52vh',
        overflowY: 'auto',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <div
            style={{
              width: 28,
              height: 28,
              borderRadius: 8,
              background: accentColor,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fff',
            }}
          >
            <FeatureSvgIcon type={feature.featureType} size={14} />
          </div>
          <div>
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>{label}</div>
            <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
              {feature.h3Index} · v{feature.version}
            </div>
          </div>
        </div>
        <button
          onClick={onClose}
          style={{
            background: 'transparent',
            border: 'none',
            color: 'var(--text-muted)',
            cursor: 'pointer',
            fontSize: 14,
            padding: 4,
          }}
        >
          ✕
        </button>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 12 }}>
        <span
          style={{
            background: statusColors.bg,
            color: statusColors.text,
            border: `1px solid ${statusColors.border}`,
            borderRadius: 6,
            padding: '2px 8px',
            fontSize: 10.5,
            fontWeight: 600,
          }}
        >
          {feature.status}
        </span>
        <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
          {feature.lat.toFixed(5)}, {feature.lng.toFixed(5)}
        </span>
      </div>

      <div style={{ marginTop: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-secondary)', marginBottom: 5 }}>
          <span>Consensus Confidence</span>
          <span className="mono" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
            {(feature.confidenceScore * 100).toFixed(1)}%
          </span>
        </div>
        <div style={{ height: 5, background: 'rgba(255,255,255,0.08)', borderRadius: 9999, overflow: 'hidden' }}>
          <div
            style={{
              width: `${Math.round(feature.confidenceScore * 100)}%`,
              height: '100%',
              background: feature.confidenceScore >= 0.75 ? '#10b981' : '#f59e0b',
              transition: 'width 0.3s ease',
            }}
          />
        </div>
      </div>

      <div className="tabular" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, marginTop: 12, fontSize: 11 }}>
        <div style={{ background: 'rgba(255,255,255,0.03)', padding: '7px 9px', borderRadius: 8, border: '1px solid var(--border-subtle)' }}>
          <div style={{ color: 'var(--text-muted)', fontSize: 10 }}>Vehicles</div>
          <div style={{ fontWeight: 600, marginTop: 2 }}>{feature.supportingVehicles.length}</div>
        </div>
        <div style={{ background: 'rgba(255,255,255,0.03)', padding: '7px 9px', borderRadius: 8, border: '1px solid var(--border-subtle)' }}>
          <div style={{ color: 'var(--text-muted)', fontSize: 10 }}>Positive</div>
          <div style={{ fontWeight: 600, color: '#34d399', marginTop: 2 }}>
            {feature.positiveCount > 0 ? `+${feature.positiveCount}` : '0'}
          </div>
        </div>
        <div style={{ background: 'rgba(255,255,255,0.03)', padding: '7px 9px', borderRadius: 8, border: '1px solid var(--border-subtle)' }}>
          <div style={{ color: 'var(--text-muted)', fontSize: 10 }}>Negative</div>
          <div style={{ fontWeight: 600, color: feature.negativeCount > 0 ? '#f87171' : 'var(--text-muted)', marginTop: 2 }}>
            {feature.negativeCount > 0 ? `-${feature.negativeCount}` : '0'}
          </div>
        </div>
      </div>

      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginTop: 14, marginBottom: 6 }}>
        Audit History
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        {history.slice(-6).reverse().map((h) => (
          <div
            key={h.id}
            style={{
              background: 'rgba(255,255,255,0.025)',
              border: '1px solid var(--border-subtle)',
              padding: '7px 9px',
              borderRadius: 7,
              fontSize: 11,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span className="mono" style={{ fontSize: 10, color: 'var(--text-primary)' }}>
                v{h.version} · {h.previousStatus || 'NEW'} → {h.newStatus}
              </span>
              <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                {new Date(h.changedAt).toLocaleTimeString([], { hour12: false })}
              </span>
            </div>
            <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>{h.changeReason}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

