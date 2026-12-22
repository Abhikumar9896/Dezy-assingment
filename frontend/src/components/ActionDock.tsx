import React from 'react';
import { IconActivity, IconHexagon, IconMapPin, IconMoon, IconRoute, IconSun } from './Icons';

interface Props {
  reportMode: boolean;
  routeMode: boolean;
  showH3Grid: boolean;
  drawerOpen: boolean;
  darkMode: boolean;
  onToggleReport: () => void;
  onToggleRoute: () => void;
  onToggleH3: () => void;
  onToggleDrawer: () => void;
  onToggleTheme: () => void;
}

export function ActionDock({
  reportMode,
  routeMode,
  showH3Grid,
  drawerOpen,
  darkMode,
  onToggleReport,
  onToggleRoute,
  onToggleH3,
  onToggleDrawer,
  onToggleTheme,
}: Props) {
  return (
    <div
      className="hud-panel"
      style={{
        position: 'absolute',
        bottom: 20,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 1000,
        borderRadius: 14,
        padding: 6,
        display: 'flex',
        alignItems: 'center',
        gap: 6,
      }}
    >
      <DockButton active={reportMode} onClick={onToggleReport} icon={<IconMapPin size={14} />} label="Report Pin" />
      <DockButton active={routeMode} onClick={onToggleRoute} icon={<IconRoute size={14} />} label="Route Check" />
      <DockButton active={showH3Grid} onClick={onToggleH3} icon={<IconHexagon size={14} />} label="H3 Grid" />
      <DockButton active={drawerOpen} onClick={onToggleDrawer} icon={<IconActivity size={14} />} label="Telemetry" />
      <DockButton
        active={false}
        onClick={onToggleTheme}
        icon={darkMode ? <IconSun size={14} /> : <IconMoon size={14} />}
        label={darkMode ? 'Light' : 'Dark'}
      />
    </div>
  );
}

function DockButton({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '7px 12px',
        borderRadius: 9,
        border: 'none',
        background: active ? 'rgba(59, 130, 246, 0.22)' : 'transparent',
        color: active ? '#60a5fa' : 'var(--text-secondary)',
        fontSize: 12,
        fontWeight: 500,
        cursor: 'pointer',
      }}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

