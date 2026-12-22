import { MapFeature } from '../types';

export const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:4000';
export const WS_BASE = import.meta.env.VITE_WS_URL || 'ws://localhost:4000/ws';

export const FEATURE_META: Record<string, { label: string; color: string; svg: string }> = {
  ROAD_CLOSURE: {
    label: 'Road Closure',
    color: '#dc2626',
    svg: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/></svg>',
  },
  POTHOLE: {
    label: 'Pothole',
    color: '#ea580c',
    svg: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
  },
  CONSTRUCTION: {
    label: 'Construction',
    color: '#d97706',
    svg: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="2" y="6" width="20" height="8" rx="1"/><path d="M17 14v7M7 14v7M17 3v3M7 3v3"/></svg>',
  },
  SPEED_LIMIT: {
    label: 'Speed Limit',
    color: '#2563eb',
    svg: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/></svg>',
  },
  OBSTACLE: {
    label: 'Obstacle',
    color: '#db2777',
    svg: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
  },
};

export function getPinBg(f: MapFeature): string {
  if (f.status === 'REJECTED' || f.status === 'EXPIRED' || f.status === 'CLEARED') return '#52525b';
  if (f.status === 'CANDIDATE') return '#d97706';
  return FEATURE_META[f.featureType]?.color || '#059669';
}

