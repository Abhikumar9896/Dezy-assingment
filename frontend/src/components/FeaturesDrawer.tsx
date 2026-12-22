import { FEATURE_META, getPinBg } from '../constants/features';
import { LiveEvent, MapFeature } from '../types';
import { FeatureSvgIcon } from './Icons';

interface Props {
  activeTab: 'features' | 'stream';
  onTabChange: (tab: 'features' | 'stream') => void;
  features: MapFeature[];
  events: LiveEvent[];
  selectedFeatureId: string | null;
  onSelectFeature: (f: MapFeature) => void;
}

export function FeaturesDrawer({
  activeTab,
  onTabChange,
  features,
  events,
  selectedFeatureId,
  onSelectFeature,
}: Props) {
  return (
    <div
      className="hud-panel"
      style={{
        pointerEvents: 'auto',
        flex: 1,
        minHeight: 0,
        borderRadius: 14,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      <div style={{ display: 'flex', gap: 18, padding: '0 16px', borderBottom: '1px solid var(--border-subtle)' }}>
        <TabBtn active={activeTab === 'features'} onClick={() => onTabChange('features')} label={`Features (${features.length})`} />
        <TabBtn active={activeTab === 'stream'} onClick={() => onTabChange('stream')} label={`Event Stream (${events.length})`} />
      </div>

      <div className="custom-scrollbar" style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {activeTab === 'features' ? (
          features.map((f) => {
            const meta = FEATURE_META[f.featureType];
            const isSel = selectedFeatureId === f.id;
            return (
              <div
                key={f.id}
                onClick={() => onSelectFeature(f)}
                style={{
                  background: isSel ? 'var(--glass-hover)' : 'rgba(255,255,255,0.025)',
                  border: `1px solid ${isSel ? 'rgba(59,130,246,0.55)' : 'var(--border-subtle)'}`,
                  borderRadius: 9,
                  padding: '9px 11px',
                  cursor: 'pointer',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 500, fontSize: 12.5 }}>
                    <span style={{ color: getPinBg(f), display: 'flex' }}>
                      <FeatureSvgIcon type={f.featureType} size={13} />
                    </span>
                    {meta?.label || f.featureType}
                  </div>
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 600,
                      color: f.status === 'CONFIRMED' ? '#34d399' : f.status === 'CANDIDATE' ? '#fbbf24' : '#71717a',
                    }}
                  >
                    {f.status}
                  </span>
                </div>
                <div className="tabular" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-muted)', marginTop: 5 }}>
                  <span>{(f.confidenceScore * 100).toFixed(0)}% conf · {f.supportingVehicles.length} veh</span>
                  <span className="mono" style={{ fontSize: 10 }}>{f.h3Index}</span>
                </div>
                <div style={{ height: 2, background: 'rgba(255,255,255,0.06)', borderRadius: 9999, marginTop: 6, overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${Math.round(f.confidenceScore * 100)}%`,
                      height: '100%',
                      background: getPinBg(f),
                    }}
                  />
                </div>
              </div>
            );
          })
        ) : events.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 8 }}>Listening for stream events...</div>
        ) : (
          events.map((e) => (
            <div
              key={e.id}
              style={{
                background: 'rgba(255,255,255,0.025)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 8,
                padding: '7px 10px',
                fontSize: 11,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="mono" style={{ fontWeight: 600, fontSize: 10.5 }}>{e.eventType}</span>
                <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 10 }}>{e.time}</span>
              </div>
              <div className="tabular" style={{ display: 'flex', justifyContent: 'space-between', marginTop: 3, color: 'var(--text-secondary)' }}>
                <span>{FEATURE_META[e.featureType]?.label || e.featureType}</span>
                <span>{e.status} · {(e.confidence * 100).toFixed(0)}%</span>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function TabBtn({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return (
    <button
      onClick={onClick}
      style={{
        padding: '10px 0',
        background: 'transparent',
        border: 'none',
        borderBottom: active ? '2px solid #3b82f6' : '2px solid transparent',
        color: active ? 'var(--text-primary)' : 'var(--text-muted)',
        fontWeight: 500,
        fontSize: 12,
        cursor: 'pointer',
      }}
    >
      {label}
    </button>
  );
}

