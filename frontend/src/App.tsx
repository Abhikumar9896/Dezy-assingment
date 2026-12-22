import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { cellToBoundary, gridDisk, latLngToCell } from 'h3-js';
import { ActionDock } from './components/ActionDock';
import { CommandPalette } from './components/CommandPalette';
import { FeatureInspector } from './components/FeatureInspector';
import { FeaturesDrawer } from './components/FeaturesDrawer';
import { IconSearch } from './components/Icons';
import { TelemetryHud } from './components/TelemetryHud';
import { API_BASE, FEATURE_META, getPinBg, WS_BASE } from './constants/features';
import { HistoryEntry, LiveEvent, MapFeature } from './types';

export default function App() {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const featureMarkersRef = useRef<Map<string, L.Marker>>(new Map());
  const vehicleMarkersRef = useRef<Map<string, L.Marker>>(new Map());
  const vehicleTrailsRef = useRef<Map<string, [number, number][]>>(new Map());
  const vehicleOverlayRef = useRef<L.LayerGroup | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const h3LayerRef = useRef<L.LayerGroup | null>(null);

  const [features, setFeatures] = useState<Map<string, MapFeature>>(new Map());
  const [activeVehicles, setActiveVehicles] = useState<Set<string>>(new Set());
  const [registeredVehicles, setRegisteredVehicles] = useState(0);
  const [totalObs, setTotalObs] = useState(0);
  const [throughput, setThroughput] = useState<number[]>(Array(15).fill(0));
  const eventTickRef = useRef(0);

  const [selectedVehicle, setSelectedVehicle] = useState<string | null>(null);
  const [selectedFeature, setSelectedFeature] = useState<MapFeature | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [events, setEvents] = useState<LiveEvent[]>([]);
  const [wsConnected, setWsConnected] = useState(false);

  const [darkMode, setDarkMode] = useState(true);
  const [showH3Grid, setShowH3Grid] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [activeTab, setActiveTab] = useState<'features' | 'stream'>('features');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'CONFIRMED' | 'CANDIDATE' | 'INACTIVE'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cursorInfo, setCursorInfo] = useState<{ lat: number; lng: number; h3: string } | null>(null);

  const [reportMode, setReportMode] = useState(false);
  const [draftPin, setDraftPin] = useState<{ lat: number; lng: number } | null>(null);
  const [draftType, setDraftType] = useState<'ROAD_CLOSURE' | 'POTHOLE' | 'CONSTRUCTION' | 'SPEED_LIMIT' | 'OBSTACLE'>('ROAD_CLOSURE');
  const [draftEvidence, setDraftEvidence] = useState<'POSITIVE' | 'NEGATIVE'>('POSITIVE');
  const [submitting, setSubmitting] = useState(false);

  const [routeMode, setRouteMode] = useState(false);
  const [routePoints, setRoutePoints] = useState<[number, number][]>([]);
  const [corridorHazardIds, setCorridorHazardIds] = useState<Set<string>>(new Set());

  const reportModeRef = useRef(reportMode);
  reportModeRef.current = reportMode;
  const routeModeRef = useRef(routeMode);
  routeModeRef.current = routeMode;
  const selectedFeatureIdRef = useRef<string | null>(null);
  selectedFeatureIdRef.current = selectedFeature?.id || null;
  const selectedVehicleRef = useRef<string | null>(null);
  selectedVehicleRef.current = selectedVehicle;

  const fetchFeatureHistory = async (featureId: string) => {
    try {
      const res = await fetch(`${API_BASE}/api/v1/map/features/${featureId}/history`);
      const data = await res.json();
      setHistory(data.history || []);
    } catch {
      setHistory([]);
    }
  };

  const loadHistory = async (feature: MapFeature, flyTo = false) => {
    setSelectedFeature(feature);
    if (flyTo && mapRef.current) {
      mapRef.current.flyTo([feature.lat, feature.lng], 16, { duration: 0.5 });
    }
    await fetchFeatureHistory(feature.id);
  };

  const drawVehicleOverlay = (vehicleId: string | null) => {
    const layer = vehicleOverlayRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (!vehicleId) return;

    const trail = vehicleTrailsRef.current.get(vehicleId);
    if (!trail || trail.length === 0) return;

    if (trail.length > 1) {
      L.polyline(trail, { color: '#22d3ee', weight: 2.5, opacity: 0.85, dashArray: '5 5' }).addTo(layer);
    }

    const latest = trail[trail.length - 1];
    try {
      const center = latLngToCell(latest[0], latest[1], 9);
      gridDisk(center, 1).forEach((cell, idx) => {
        L.polygon(cellToBoundary(cell) as [number, number][], {
          color: '#22d3ee',
          weight: idx === 0 ? 1.8 : 1,
          opacity: idx === 0 ? 0.85 : 0.4,
          fillColor: '#22d3ee',
          fillOpacity: idx === 0 ? 0.14 : 0.05,
          interactive: false,
        }).addTo(layer);
      });
    } catch {
      // Ignore invalid coordinates
    }
  };

  const submitManualObservation = async () => {
    if (!draftPin || submitting) return;
    setSubmitting(true);
    try {
      const authRes = await fetch(`${API_BASE}/api/v1/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vehicleId: 'ops-console-01', name: 'Ops Console' }),
      });
      const { token } = (await authRes.json()) as { token: string };

      await fetch(`${API_BASE}/api/v1/observations/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          observations: [
            {
              observationId: crypto.randomUUID(),
              featureType: draftType,
              evidenceType: draftEvidence,
              lat: draftPin.lat,
              lng: draftPin.lng,
              sensorConfidence: 0.95,
              observedAt: new Date().toISOString(),
              metadata: { source: 'ops-console' },
            },
          ],
        }),
      });
      setDraftPin(null);
      setReportMode(false);
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    const layer = routeLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (routePoints.length === 0) {
      setCorridorHazardIds(new Set());
      return;
    }

    routePoints.forEach((pt) => {
      L.circleMarker(pt, { radius: 5, color: '#fff', fillColor: '#3b82f6', fillOpacity: 1, weight: 2 }).addTo(layer);
    });

    if (routePoints.length >= 2) {
      L.polyline(routePoints, { color: '#3b82f6', weight: 4, opacity: 0.85 }).addTo(layer);
      fetch(`${API_BASE}/api/v1/map/route-corridor`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          coordinates: routePoints.map(([lat, lng]) => [lng, lat]),
          bufferMeters: 80,
        }),
      })
        .then((r) => r.json())
        .then((d) => setCorridorHazardIds(new Set<string>((d.hazards || []).map((h: { id: string }) => h.id))))
        .catch(() => {});
    }
  }, [routePoints]);

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current, { zoomControl: false }).setView([28.6315, 77.2167], 15);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);

    h3LayerRef.current = L.layerGroup().addTo(map);
    vehicleOverlayRef.current = L.layerGroup().addTo(map);
    routeLayerRef.current = L.layerGroup().addTo(map);

    map.on('click', (e: L.LeafletMouseEvent) => {
      if (reportModeRef.current) setDraftPin({ lat: e.latlng.lat, lng: e.latlng.lng });
      else if (routeModeRef.current) setRoutePoints((prev) => [...prev, [e.latlng.lat, e.latlng.lng]]);
      else if (selectedVehicleRef.current) {
        setSelectedVehicle(null);
        vehicleOverlayRef.current?.clearLayers();
      }
    });

    map.on('mousemove', (e: L.LeafletMouseEvent) => {
      try {
        setCursorInfo({ lat: e.latlng.lat, lng: e.latlng.lng, h3: latLngToCell(e.latlng.lat, e.latlng.lng, 9) });
      } catch {
        // Ignore
      }
    });

    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const fetchStats = () => {
      fetch(`${API_BASE}/api/v1/map/stats`)
        .then((r) => r.json())
        .then((d) => {
          setTotalObs(d.observations || 0);
          setRegisteredVehicles(d.vehicles || 0);
        })
        .catch(() => {});
    };
    fetchStats();
    const statsId = setInterval(fetchStats, 4000);
    const sparkId = setInterval(() => {
      const count = eventTickRef.current;
      eventTickRef.current = 0;
      setThroughput((prev) => [...prev.slice(1), count]);
    }, 2000);
    return () => {
      clearInterval(statsId);
      clearInterval(sparkId);
    };
  }, []);

  useEffect(() => {
    fetch(`${API_BASE}/api/v1/map/region?minLat=28.60&minLng=77.19&maxLat=28.66&maxLng=77.24&status=ALL`)
      .then((r) => r.json())
      .then((data) => {
        const next = new Map<string, MapFeature>();
        for (const f of data.features || []) next.set(f.id, f);
        setFeatures(next);
      })
      .catch(() => {});

    let ws: WebSocket | null = null;
    let disposed = false;

    // The WS gateway requires a JWT; fetch a dashboard-scoped token first.
    const connectWs = async () => {
      try {
        const authRes = await fetch(`${API_BASE}/api/v1/auth/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ vehicleId: 'ops-console-01', name: 'Ops Console', role: 'dashboard' }),
        });
        if (!authRes.ok || disposed) return;
        const { token } = (await authRes.json()) as { token: string };
        if (disposed) return;
        ws = new WebSocket(`${WS_BASE}?token=${encodeURIComponent(token)}`);
      } catch {
        return; // API unreachable — dashboard stays in OFFLINE state
      }
      if (!ws || disposed) return;

      ws.onopen = () => setWsConnected(true);
      ws.onclose = () => setWsConnected(false);

      ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.eventType === 'VEHICLE_POSITION' && mapRef.current) {
          setActiveVehicles((prev) => (prev.has(msg.vehicleId) ? prev : new Set(prev).add(msg.vehicleId)));
          const trail = vehicleTrailsRef.current.get(msg.vehicleId) || [];
          trail.push([msg.lat, msg.lng]);
          if (trail.length > 20) trail.shift();
          vehicleTrailsRef.current.set(msg.vehicleId, trail);

          if (selectedVehicleRef.current === msg.vehicleId) drawVehicleOverlay(msg.vehicleId);

          const existing = vehicleMarkersRef.current.get(msg.vehicleId);
          if (existing) {
            existing.setLatLng([msg.lat, msg.lng]);
          } else {
            const icon = L.divIcon({ className: '', html: '<div class="vehicle-dot"></div>', iconSize: [10, 10], iconAnchor: [5, 5] });
            const marker = L.marker([msg.lat, msg.lng], { icon })
              .bindTooltip(`${msg.vehicleId} · Click for H3 & trail`, { direction: 'top', offset: [0, -6] })
              .on('click', (e) => {
                L.DomEvent.stopPropagation(e);
                setSelectedVehicle(msg.vehicleId);
                drawVehicleOverlay(msg.vehicleId);
              })
              .addTo(mapRef.current);
            vehicleMarkersRef.current.set(msg.vehicleId, marker);
          }
          return;
        }

        if (msg.feature) {
          eventTickRef.current += 1;
          const f: MapFeature = msg.feature;

          if (mapRef.current) {
            const ping = L.marker([f.lat, f.lng], {
              icon: L.divIcon({ className: '', html: '<div class="radar-ping"></div>', iconSize: [0, 0] }),
              interactive: false,
            }).addTo(mapRef.current);
            setTimeout(() => ping.remove(), 1100);
          }

          setFeatures((prev) => new Map(prev).set(f.id, f));
          if (selectedFeatureIdRef.current === f.id) {
            setSelectedFeature(f);
            fetchFeatureHistory(f.id);
          }

          setEvents((prev) => [
            {
              id: `${f.id}-${f.version}-${Date.now()}`,
              time: new Date().toLocaleTimeString([], { hour12: false }),
              eventType: msg.eventType,
              featureType: f.featureType,
              status: f.status,
              confidence: f.confidenceScore,
            },
            ...prev.slice(0, 49),
          ]);
        }
      } catch {
        // Ignore malformed messages
      }
      };
    };

    connectWs();

    return () => {
      disposed = true;
      ws?.close();
    };
  }, []);

  const filteredFeatures = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return Array.from(features.values()).filter((f) => {
      if (statusFilter === 'INACTIVE' && !['REJECTED', 'CLEARED', 'EXPIRED'].includes(f.status)) return false;
      if (statusFilter !== 'ALL' && statusFilter !== 'INACTIVE' && f.status !== statusFilter) return false;
      if (q) {
        const label = (FEATURE_META[f.featureType]?.label || f.featureType).toLowerCase();
        return label.includes(q) || f.h3Index.toLowerCase().includes(q) || f.status.toLowerCase().includes(q);
      }
      return true;
    });
  }, [features, statusFilter, searchQuery]);

  useEffect(() => {
    const layer = h3LayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (!showH3Grid) return;

    const seen = new Set<string>();
    filteredFeatures.forEach((f) => {
      if (seen.has(f.h3Index)) return;
      seen.add(f.h3Index);
      try {
        L.polygon(cellToBoundary(f.h3Index) as [number, number][], {
          color: '#3b82f6',
          weight: 1,
          opacity: 0.4,
          fillColor: '#3b82f6',
          fillOpacity: 0.05,
          interactive: false,
        }).addTo(layer);
      } catch {
        // Ignore
      }
    });
  }, [filteredFeatures, showH3Grid]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const visibleIds = new Set(filteredFeatures.map((f) => f.id));
    featureMarkersRef.current.forEach((marker, id) => {
      if (!visibleIds.has(id)) {
        marker.remove();
        featureMarkersRef.current.delete(id);
      }
    });

    filteredFeatures.forEach((f) => {
      const meta = FEATURE_META[f.featureType];
      const bg = getPinBg(f);
      const isHit = corridorHazardIds.has(f.id);
      const stateClass = `${f.status === 'CANDIDATE' ? 'is-candidate' : ['REJECTED', 'CLEARED', 'EXPIRED'].includes(f.status) ? 'is-inactive' : ''} ${isHit ? 'is-hazard-hit' : ''}`;
      const icon = L.divIcon({
        className: '',
        html: `<div class="feature-pin ${stateClass}" style="background:${bg}">${meta?.svg || ''}</div>`,
        iconSize: [30, 30],
        iconAnchor: [15, 15],
      });
      const tooltipHtml = `<div style="font-size:11px;line-height:1.4;"><strong>${meta?.label || f.featureType}</strong> · ${f.status}<br/>Conf: ${(f.confidenceScore * 100).toFixed(0)}% · ${f.supportingVehicles.length} vehicles<br/><span style="color:#94a3b8;font-family:monospace;">${f.h3Index}</span></div>`;

      const existing = featureMarkersRef.current.get(f.id);
      if (existing) {
        existing.setIcon(icon);
        existing.setTooltipContent(tooltipHtml);
      } else {
        const marker = L.marker([f.lat, f.lng], { icon })
          .bindTooltip(tooltipHtml, { direction: 'top', offset: [0, -15] })
          .on('click', (e) => {
            L.DomEvent.stopPropagation(e);
            loadHistory(f);
          })
          .addTo(map);
        featureMarkersRef.current.set(f.id, marker);
      }
    });
  }, [filteredFeatures, corridorHazardIds]);

  return (
    <div style={{ position: 'relative', height: '100vh', width: '100vw', overflow: 'hidden' }}>
      <div className={darkMode ? 'dark-tiles' : ''} style={{ position: 'absolute', inset: 0, cursor: reportMode || routeMode ? 'crosshair' : 'grab' }}>
        <div ref={mapContainerRef} style={{ height: '100%', width: '100%' }} />
      </div>

      {/* Top-Left Omnibox */}
      <div style={{ position: 'absolute', top: 16, left: 16, zIndex: 1000, display: 'flex', flexDirection: 'column', gap: 8, width: 340 }}>
        <div className="hud-panel" style={{ borderRadius: 12, padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ width: 26, height: 26, borderRadius: 7, background: '#2563eb', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 12, flexShrink: 0 }}>
            SM
          </div>
          <span style={{ color: 'var(--text-muted)', display: 'flex' }}><IconSearch size={14} /></span>
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search StrataMap or H3 cell..."
            style={{ background: 'transparent', border: 'none', outline: 'none', color: 'var(--text-primary)', fontSize: 12.5, width: '100%' }}
          />
          {searchQuery ? (
            <button onClick={() => setSearchQuery('')} style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 12 }}>✕</button>
          ) : (
            <button onClick={() => setCmdOpen(true)} className="mono" style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid var(--border-subtle)', borderRadius: 5, padding: '2px 6px', color: 'var(--text-muted)', fontSize: 10, cursor: 'pointer' }}>
              ⌘K
            </button>
          )}
        </div>

        <div style={{ display: 'flex', gap: 6 }}>
          {(['ALL', 'CONFIRMED', 'CANDIDATE', 'INACTIVE'] as const).map((status) => (
            <button
              key={status}
              onClick={() => setStatusFilter(status)}
              className="hud-panel"
              style={{
                padding: '5px 10px',
                borderRadius: 8,
                fontSize: 11,
                fontWeight: 500,
                cursor: 'pointer',
                background: statusFilter === status ? 'rgba(37, 99, 235, 0.85)' : undefined,
                color: statusFilter === status ? '#fff' : 'var(--text-secondary)',
              }}
            >
              {status === 'ALL' ? 'All' : status.charAt(0) + status.slice(1).toLowerCase()}
            </button>
          ))}
        </div>

        {reportMode && (
          <div className="hud-panel" style={{ borderRadius: 12, padding: 14, fontSize: 12 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Drop Observation Pin</div>
            {!draftPin ? (
              <div style={{ color: 'var(--text-secondary)', fontSize: 11.5 }}>Click any road on the map to place an observation.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{draftPin.lat.toFixed(5)}, {draftPin.lng.toFixed(5)}</div>
                <select value={draftType} onChange={(e) => setDraftType(e.target.value as typeof draftType)} style={{ background: 'rgba(255,255,255,0.06)', color: 'var(--text-primary)', border: '1px solid var(--border-strong)', borderRadius: 7, padding: '6px 8px', fontSize: 12 }}>
                  <option value="ROAD_CLOSURE">Road Closure</option>
                  <option value="POTHOLE">Pothole</option>
                  <option value="CONSTRUCTION">Construction</option>
                  <option value="SPEED_LIMIT">Speed Limit</option>
                  <option value="OBSTACLE">Obstacle</option>
                </select>
                <select value={draftEvidence} onChange={(e) => setDraftEvidence(e.target.value as typeof draftEvidence)} style={{ background: 'rgba(255,255,255,0.06)', color: 'var(--text-primary)', border: '1px solid var(--border-strong)', borderRadius: 7, padding: '6px 8px', fontSize: 12 }}>
                  <option value="POSITIVE">Positive (Hazard Present)</option>
                  <option value="NEGATIVE">Negative (Road Clear)</option>
                </select>
                <button onClick={submitManualObservation} disabled={submitting} style={{ background: '#2563eb', color: '#fff', border: 'none', borderRadius: 7, padding: '7px 10px', fontWeight: 600, fontSize: 12, cursor: 'pointer' }}>
                  {submitting ? 'Publishing...' : 'Submit to Pipeline'}
                </button>
              </div>
            )}
          </div>
        )}

        {routeMode && (
          <div className="hud-panel" style={{ borderRadius: 12, padding: 12, fontSize: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Route Corridor Check</strong>
              <button onClick={() => setRoutePoints([])} style={{ background: 'transparent', border: 'none', color: '#60a5fa', cursor: 'pointer', fontSize: 11 }}>Clear</button>
            </div>
            <div style={{ color: 'var(--text-secondary)', fontSize: 11, marginTop: 4 }}>
              {routePoints.length < 2 ? 'Click 2+ points on the map to trace a route.' : `${corridorHazardIds.size} confirmed hazard(s) within 80m of route.`}
            </div>
          </div>
        )}
      </div>

      <TelemetryHud
        wsConnected={wsConnected}
        fleetCount={activeVehicles.size > 0 ? activeVehicles.size : registeredVehicles}
        totalObs={totalObs}
        throughput={throughput}
      />

      <div style={{ position: 'absolute', top: 70, right: 16, bottom: 76, width: 360, zIndex: 999, display: 'flex', flexDirection: 'column', gap: 12, pointerEvents: 'none' }}>
        {selectedFeature && (
          <div style={{ pointerEvents: 'auto' }}>
            <FeatureInspector
              feature={selectedFeature}
              history={history}
              label={FEATURE_META[selectedFeature.featureType]?.label || selectedFeature.featureType}
              accentColor={getPinBg(selectedFeature)}
              onClose={() => setSelectedFeature(null)}
            />
          </div>
        )}

        {drawerOpen && (
          <FeaturesDrawer
            activeTab={activeTab}
            onTabChange={setActiveTab}
            features={filteredFeatures}
            events={events}
            selectedFeatureId={selectedFeature?.id || null}
            onSelectFeature={(f) => loadHistory(f, true)}
          />
        )}
      </div>

      {cursorInfo && !selectedVehicle && (
        <div className="hud-panel mono" style={{ position: 'absolute', bottom: 20, left: 16, zIndex: 999, borderRadius: 9, padding: '5px 10px', fontSize: 10.5, color: 'var(--text-secondary)', display: 'flex', gap: 10 }}>
          <span>{cursorInfo.lat.toFixed(5)}, {cursorInfo.lng.toFixed(5)}</span>
          <span style={{ color: '#60a5fa' }}>{cursorInfo.h3}</span>
        </div>
      )}

      {selectedVehicle && (
        <div className="hud-panel" style={{ position: 'absolute', bottom: 20, left: 16, zIndex: 1000, borderRadius: 10, padding: '7px 12px', fontSize: 11.5, display: 'flex', alignItems: 'center', gap: 10, borderColor: 'rgba(34, 211, 238, 0.4)' }}>
          <span style={{ color: '#22d3ee', fontWeight: 600 }}>Tracking {selectedVehicle}</span>
          <span style={{ color: 'var(--text-muted)' }}>H3 Disk + GPS Trail</span>
          <button onClick={() => { setSelectedVehicle(null); vehicleOverlayRef.current?.clearLayers(); }} style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>✕</button>
        </div>
      )}

      <ActionDock
        reportMode={reportMode}
        routeMode={routeMode}
        showH3Grid={showH3Grid}
        drawerOpen={drawerOpen}
        darkMode={darkMode}
        onToggleReport={() => { setRouteMode(false); setReportMode((v) => !v); setDraftPin(null); }}
        onToggleRoute={() => { setReportMode(false); setRouteMode((v) => !v); }}
        onToggleH3={() => setShowH3Grid((v) => !v)}
        onToggleDrawer={() => setDrawerOpen((v) => !v)}
        onToggleTheme={() => setDarkMode((v) => !v)}
      />

      <CommandPalette
        open={cmdOpen}
        features={Array.from(features.values())}
        onClose={() => setCmdOpen(false)}
        onSelectFeature={(f) => loadHistory(f, true)}
        onAction={(action) => {
          if (action === 'toggle-h3') setShowH3Grid((v) => !v);
          if (action === 'toggle-theme') setDarkMode((v) => !v);
          if (action === 'toggle-report') { setRouteMode(false); setReportMode((v) => !v); }
          if (action === 'toggle-route') { setReportMode(false); setRouteMode((v) => !v); }
        }}
      />
    </div>
  );
}
