import { Sparkline } from './Sparkline';

interface Props {
  wsConnected: boolean;
  fleetCount: number;
  totalObs: number;
  throughput: number[];
}

export function TelemetryHud({ wsConnected, fleetCount, totalObs, throughput }: Props) {
  return (
    <div
      className="hud-panel"
      style={{
        position: 'absolute',
        top: 16,
        right: 16,
        zIndex: 1000,
        borderRadius: 12,
        padding: '7px 14px',
        display: 'flex',
        alignItems: 'center',
        gap: 14,
        fontSize: 12,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          color: wsConnected ? '#34d399' : '#f87171',
          fontWeight: 500,
        }}
      >
        <span
          className={wsConnected ? 'live-beacon' : ''}
          style={{
            width: 6,
            height: 6,
            borderRadius: '50%',
            background: wsConnected ? '#10b981' : '#ef4444',
          }}
        />
        {wsConnected ? 'LIVE' : 'OFFLINE'}
      </div>

      <div style={{ width: 1, height: 14, background: 'var(--border-subtle)' }} />
      <div className="tabular" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
        <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>Fleet</span>
        <span style={{ fontWeight: 600 }}>{fleetCount}</span>
      </div>
      <div className="tabular" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
        <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>Observations</span>
        <span style={{ fontWeight: 600 }}>{totalObs}</span>
      </div>
      <div style={{ width: 1, height: 14, background: 'var(--border-subtle)' }} />

      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>Stream</span>
        <Sparkline data={throughput} />
      </div>
    </div>
  );
}

