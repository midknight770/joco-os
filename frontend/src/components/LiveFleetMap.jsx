import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MapPin, RefreshCw } from 'lucide-react';
import { formatWhen } from '../utils/geo.js';

const BASEMAP_STYLES = [
  'https://tiles.openfreemap.org/styles/dark',
  'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'
];
const NYC_CENTER = [-73.9712, 40.7505];
const FLAG_COLORS = { COLLECT: '#d14d41', SERVICE_ON_SITE: '#FFB020', INSPECT: '#4385be', ADMIN_DOCK: '#8b7ec8' };
const FRESH_COLOR = '#ce5d97';
const FLEET_COLOR = '#b7b1a4';
const CLUSTER_COLOR = '#da702c';
const LEGEND = [
  ['#d14d41', 'Collect'],
  ['#FFB020', 'Service On Site'],
  ['#4385be', 'Inspect'],
  ['#8b7ec8', 'Admin Dock'],
  ['#b7b1a4', 'Bike (fleet view)'],
  ['#ce5d97', 'Fresh flag ≤1h'],
];

export default function LiveFleetMap({
  stations = [],
  vehicles = [],
  flagVehicles = [],
  collectEvents = {},
  onSelectStation,
  onSelectVehicle,
  onRefreshPositions,
  selectedStationId
}) {
  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const stationMarkersRef = useRef([]);
  const vehiclesRef = useRef(vehicles);
  const collectEventsRef = useRef(collectEvents);
  const onSelectVehicleRef = useRef(onSelectVehicle);
  const onSelectStationRef = useRef(onSelectStation);
  const onRefreshPositionsRef = useRef(onRefreshPositions);
  const popupRef = useRef(null);
  const pendingFeaturesRef = useRef([]);
  const autoRefreshedRef = useRef(false);
  const refreshingRef = useRef(false);
  const [mapLoaded, setMapLoaded] = useState(false);
  const [plotStats, setPlotStats] = useState({ plotted: 0, total: 0 });
  const [basemapFailed, setBasemapFailed] = useState(false);
  const [mapError, setMapError] = useState('');
  const [viewMode, setViewMode] = useState('flagged');
  const [showStates, setShowStates] = useState({
    COLLECT: true,
    INSPECT: true,
    SERVICE_ON_SITE: false,
    ADMIN_DOCK: false,
  });
  const [showStations, setShowStations] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => { vehiclesRef.current = vehicles; }, [vehicles]);
  useEffect(() => { collectEventsRef.current = collectEvents; }, [collectEvents]);
  useEffect(() => { onSelectVehicleRef.current = onSelectVehicle; }, [onSelectVehicle]);
  useEffect(() => { onSelectStationRef.current = onSelectStation; }, [onSelectStation]);
  useEffect(() => { onRefreshPositionsRef.current = onRefreshPositions; }, [onRefreshPositions]);

  const stateCounts = useMemo(() => {
    const counts = { COLLECT: 0, INSPECT: 0, SERVICE_ON_SITE: 0, ADMIN_DOCK: 0 };
    for (const v of flagVehicles) {
      const t = v.flag_type || 'COLLECT';
      if (t in counts) counts[t] += 1;
    }
    return counts;
  }, [flagVehicles]);

  const shownVehicles = useMemo(() => {
    if (viewMode === 'fleet') return vehicles;
    return flagVehicles.filter((v) => showStates[v.flag_type || 'COLLECT']);
  }, [viewMode, vehicles, flagVehicles, showStates]);

  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const out = [];
    for (const v of vehicles) {
      const name = (v.name || '').toLowerCase();
      if (name.includes(q) || String(v.id) === q) out.push(v);
      if (out.length >= 6) break;
    }
    return out;
  }, [vehicles, searchQuery]);

  const handleRefreshPositions = async () => {
    if (refreshingRef.current) return;
    const fn = onRefreshPositionsRef.current;
    if (!fn) return;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      await fn();
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  };

  const refreshFnRef = useRef(() => {});
  refreshFnRef.current = handleRefreshPositions;

  // Auto-refresh positions once when the map opens (backend enforces its own cooldown).
  useEffect(() => {
    if (autoRefreshedRef.current) return;
    autoRefreshedRef.current = true;
    const t = setTimeout(() => { refreshFnRef.current(); }, 1500);
    return () => clearTimeout(t);
  }, []);

  const focusBike = (bike) => {
    if (!bike) return;
    if (viewMode === 'flagged' && !bike.flag_type) setViewMode('fleet');
    const lat = bike.coordinates?.lat ?? bike.last_lat;
    const lng = bike.coordinates?.lng ?? bike.last_lng;
    if (mapRef.current && lat != null && lng != null) {
      mapRef.current.flyTo({ center: [Number(lng), Number(lat)], zoom: 16, duration: 900 });
    }
    onSelectVehicleRef.current?.(bike);
    setSearchQuery('');
  };

  useEffect(() => {
    if (!mapContainerRef.current) return;
    let cancelled = false;
    let map = null;
    let resizeObserver = null;
    const container = mapContainerRef.current;

    const hidePopup = () => {
      if (popupRef.current) popupRef.current.remove();
    };

    const showPopup = (e) => {
      const f = e.features && e.features[0];
      if (!f) return;
      const props = f.properties || {};
      const bike = (vehiclesRef.current || []).find(
        (v) => String(v.id) === String(props.id) || v.name === props.name
      );
      const flagged =
        collectEventsRef.current[String(props.id)] || collectEventsRef.current[props.id];
      const rows = [];
      rows.push(
        `<div style="font-weight:800;color:${props.dot_color || '#d14d41'};font-size:12px;">${props.name || (bike && bike.name) || 'Bike'}</div>`
      );
      if (flagged) {
        rows.push(
          `<div style="color:#cecdc3;font-size:11px;">Flagged by ${flagged.reported_by || '—'} · ${formatWhen(flagged.reported_at)}</div>`
        );
      }
      if (bike) {
        const label = bike.location_label || bike.address;
        if (label) rows.push(`<div style="color:#b7b1a4;font-size:11px;">${label}</div>`);
      }
      if (!popupRef.current) {
        popupRef.current = new maplibregl.Popup({
          closeButton: false,
          closeOnClick: false,
          offset: 12
        });
      }
      popupRef.current.setLngLat(e.lngLat).setHTML(rows.join('')).addTo(map);
    };

    const boot = async () => {
      let styleJson = null;
      for (const styleUrl of BASEMAP_STYLES) {
        try {
          const res = await fetch(styleUrl, { cache: 'force-cache' });
          if (!res.ok) throw new Error(`style ${res.status}`);
          const json = await res.json();
          ['sprite', 'glyphs'].forEach((key) => {
            if (typeof json[key] === 'string' && !/^https?:/i.test(json[key])) {
              json[key] = new URL(json[key], styleUrl).href;
            }
          });
          styleJson = json;
          break;
        } catch {
          styleJson = null;
        }
      }
      if (cancelled) return;
      if (!styleJson) {
        setBasemapFailed(true);
        return;
      }

      map = new maplibregl.Map({
        container: mapContainerRef.current,
        style: styleJson,
        center: NYC_CENTER,
        zoom: 12.2,
        pitch: 35,
        bearing: -15,
        attributionControl: false
      });

      map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'bottom-right');
      mapRef.current = map;

      // Keep the canvas in step with its container: toggling the telemetry rail
      // (or the sidebar) changes the map's width without a window resize, which
      // MapLibre doesn't observe on its own.
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(() => {
          if (mapRef.current) mapRef.current.resize();
        });
        resizeObserver.observe(container);
      }

      const setupLayers = () => {
        if (map.getSource('vehicles-source')) return;
        try {
        map.addSource('vehicles-source', {
        type: 'geojson',
        cluster: true,
        clusterRadius: 35,
        data: { type: 'FeatureCollection', features: [] }
      });

      map.addLayer({
        id: 'vehicles-glow-layer',
        type: 'circle',
        source: 'vehicles-source',
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 10, 16, 18],
          'circle-color': ['get', 'dot_color'],
          'circle-opacity': 0.22,
          'circle-blur': 0.8
        }
      });

      map.addLayer({
        id: 'vehicles-core-layer',
        type: 'circle',
        source: 'vehicles-source',
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 6, 16, 10],
          'circle-color': ['get', 'dot_color'],
          'circle-stroke-width': 1.5,
          'circle-stroke-color': '#ffffff'
        }
      });

      map.addLayer({
        id: 'vehicles-cluster-layer',
        type: 'circle',
        source: 'vehicles-source',
        filter: ['has', 'point_count'],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 13, 16, 20],
          'circle-color': CLUSTER_COLOR,
          'circle-stroke-width': 2,
          'circle-stroke-color': '#ffffff'
        }
      });

      map.addLayer({
        id: 'vehicles-cluster-count-layer',
        type: 'symbol',
        source: 'vehicles-source',
        filter: ['has', 'point_count'],
        layout: {
          'text-field': ['get', 'point_count_abbreviated'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 12
        },
        paint: {
          'text-color': '#FFFFFF'
        }
      });

      map.on('click', 'vehicles-core-layer', (e) => {
        if (!e.features || !e.features[0]) return;
        hidePopup();
        const props = e.features[0].properties;
        const latestVehicles = vehiclesRef.current || [];
        const fullBike = latestVehicles.find(
          (v) => String(v.id) === String(props.id) || v.name === props.name
        );
        if (fullBike && onSelectVehicleRef.current) onSelectVehicleRef.current(fullBike);
      });

      map.on('click', 'vehicles-cluster-layer', (e) => {
        const f = map.queryRenderedFeatures(e.point, { layers: ['vehicles-cluster-layer'] })[0];
        if (!f) return;
        map.easeTo({ center: f.geometry.coordinates, zoom: map.getZoom() + 2.5, duration: 400 });
      });

      map.on('mouseenter', 'vehicles-core-layer', (e) => {
        map.getCanvas().style.cursor = 'pointer';
        showPopup(e);
      });
      map.on('mousemove', 'vehicles-core-layer', showPopup);
      map.on('mouseleave', 'vehicles-core-layer', () => {
        map.getCanvas().style.cursor = '';
        hidePopup();
      });

      map.on('mouseenter', 'vehicles-cluster-layer', () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'vehicles-cluster-layer', () => {
        map.getCanvas().style.cursor = '';
      });

      setMapLoaded(true);
        } catch (err) {
          setMapError(String((err && err.message) || err));
        }
        if (map.getSource('vehicles-source') && pendingFeaturesRef.current.length) {
          map.getSource('vehicles-source').setData({
            type: 'FeatureCollection',
            features: pendingFeaturesRef.current
          });
        }
      };

      map.on('style.load', setupLayers);
      map.on('load', setupLayers);
      map.on('idle', setupLayers);
      if (map.isStyleLoaded()) setupLayers();
      const ensureTimer = setInterval(() => {
        if (cancelled) {
          clearInterval(ensureTimer);
          return;
        }
        if (map && map.getSource && map.isStyleLoaded && map.isStyleLoaded()) {
          if (!map.getSource('vehicles-source')) setupLayers();
          else clearInterval(ensureTimer);
        }
      }, 1500);
    };

    boot();

    return () => {
      cancelled = true;
      hidePopup();
      popupRef.current = null;
      if (resizeObserver) resizeObserver.disconnect();
      if (map) map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const coordOf = (v) => {
      const lat = v.coordinates?.lat || v.last_lat;
      const lng = v.coordinates?.lng || v.last_lng;
      return lat && lng ? [Number(lng), Number(lat)] : null;
    };

    const plotted = shownVehicles.filter((v) => coordOf(v));
    setPlotStats({ plotted: plotted.length, total: shownVehicles.length });

    const features = plotted.map((v) => {
      const flagType = v.flag_type || null;
      const dotColor = v.is_fresh
        ? FRESH_COLOR
        : flagType
        ? (FLAG_COLORS[flagType] || FLEET_COLOR)
        : FLEET_COLOR;
      return {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: coordOf(v) },
        properties: {
          id: v.id,
          name: v.name,
          ...(flagType ? { flag_type: flagType } : {}),
          is_fresh: !!v.is_fresh,
          dot_color: dotColor,
        }
      };
    });

    pendingFeaturesRef.current = features;
    const map = mapRef.current;
    const source = map && map.getSource ? map.getSource('vehicles-source') : null;
    if (source) source.setData({ type: 'FeatureCollection', features });
  }, [shownVehicles, mapLoaded]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    stationMarkersRef.current.forEach((m) => m.remove());
    stationMarkersRef.current = [];
    if (!showStations) return;

    stations.forEach((station) => {
      const lat = station.lat || station.coordinates?.lat || station.position?.coordinates?.[1];
      const lng = station.lng || station.coordinates?.lng || station.position?.coordinates?.[0];
      if (!lat || !lng) return;

      const totalDocks = station.total_docks || station.ports?.length || 0;
      const occupiedPorts = station.ports?.filter((p) => p.state === 'OCCUPIED').length || 0;

      const el = document.createElement('div');
      el.style.cssText = `
        display: flex; align-items: center; gap: 6px;
        background: rgba(28, 27, 26, 0.92);
        border: 2px solid #3aa99f;
        padding: 4px 9px; border-radius: 20px; cursor: pointer;
        backdrop-filter: blur(6px);
        pointer-events: auto;
      `;
      el.innerHTML = `
        <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:#3aa99f;"></span>
        <span style="font-size:11px; font-weight:800; color:#FFFFFF;">${occupiedPorts}<span style="color:#6f6e69;">/</span>${totalDocks}</span>
      `;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        if (onSelectStationRef.current) onSelectStationRef.current(station);
      });
      const marker = new maplibregl.Marker({ element: el, offset: [0, 0] })
        .setLngLat([Number(lng), Number(lat)])
        .addTo(map);
      stationMarkersRef.current.push(marker);
    });
  }, [stations, selectedStationId, showStations]);

  const fitMapToData = () => {
    const map = mapRef.current;
    if (!map) return;
    const pts = [];
    for (const v of shownVehicles) {
      const lat = v.coordinates?.lat || v.last_lat;
      const lng = v.coordinates?.lng || v.last_lng;
      if (lat && lng) pts.push([Number(lng), Number(lat)]);
    }
    if (!pts.length) {
      map.easeTo({ center: NYC_CENTER, zoom: 12.2, pitch: 35, bearing: -15, duration: 600 });
      return;
    }
    const bounds = pts.reduce(
      (b, p) => b.extend(p),
      new maplibregl.LngLatBounds(pts[0], pts[0])
    );
    map.fitBounds(bounds, { padding: 60, maxZoom: 15, duration: 700 });
  };

  const pillBtn = (active) => ({
    padding: '4px 10px', borderRadius: '8px',
    border: `1px solid ${active ? '#edb449' : 'rgba(206, 205, 195,0.2)'}`,
    background: active ? 'rgba(237, 180, 73,0.12)' : 'rgba(206, 205, 195,0.05)',
    color: active ? '#edb449' : '#b7b1a4',
    fontSize: '11px', fontWeight: 700, cursor: 'pointer',
  });

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', background: '#100f0f' }}>
      <div ref={mapContainerRef} style={{ width: '100%', height: '100%' }} />
      <div style={{
        position: 'absolute',
        top: '16px',
        left: '20px',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        alignItems: 'flex-start',
        zIndex: 30,
        width: '250px',
      }}>
        <div style={{ position: 'relative', width: '100%' }}>
          <input
            value={searchQuery}
            aria-label="Search by bike ID"
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="🔎 Search by Bike ID"
            style={{
              width: '100%', boxSizing: 'border-box',
              background: 'rgba(28, 27, 26, 0.9)', border: '1px solid rgba(206, 205, 195,0.2)',
              borderRadius: '10px', padding: '8px 12px', color: '#FFFFFF',
              fontSize: '12px', outline: 'none', backdropFilter: 'blur(12px)',
            }}
          />
          {searchMatches.length > 0 && (
            <div style={{
              position: 'absolute', top: '100%', left: 0, right: 0, marginTop: '4px',
              background: 'rgba(28, 27, 26, 0.97)', border: '1px solid rgba(206, 205, 195,0.15)',
              borderRadius: '10px', overflow: 'hidden', zIndex: 40,
              backdropFilter: 'blur(12px)',
            }}>
              {searchMatches.map((b) => (
                <div
                  key={b.id}
                  onClick={() => focusBike(b)}
                  style={{
                    padding: '7px 10px', fontSize: '11px', color: '#cecdc3', cursor: 'pointer',
                    display: 'flex', justifyContent: 'space-between', gap: '8px',
                    borderBottom: '1px solid rgba(206, 205, 195,0.06)',
                  }}
                >
                  <span style={{ fontWeight: 800 }}>{b.name}</span>
                  <span style={{ color: '#6f6e69', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {b.location_label || b.address || `#${b.id}`}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div style={{
          display: 'flex',
          gap: '8px',
          flexWrap: 'wrap',
          background: 'rgba(28, 27, 26, 0.85)',
          padding: '8px 12px',
          borderRadius: '12px',
          backdropFilter: 'blur(12px)',
          width: '100%',
          boxSizing: 'border-box',
        }}>
          <button onClick={fitMapToData} style={{ padding: '5px 10px', borderRadius: '8px', border: '1px solid #edb449', background: 'rgba(237, 180, 73, 0.1)', color: '#edb449', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}>🎯 FIT ALL</button>
          <button
            onClick={handleRefreshPositions}
            disabled={refreshing || !onRefreshPositions}
            style={{
              padding: '5px 10px', borderRadius: '8px', border: '1px solid #3aa99f',
              background: 'rgba(58, 169, 159, 0.1)', color: '#3aa99f', fontSize: '12px', fontWeight: 700,
              cursor: refreshing ? 'wait' : 'pointer', opacity: refreshing ? 0.6 : 1,
            }}
          >
            {refreshing ? (<><RefreshCw size={12} strokeWidth={1.75} className="jo-spin" /> …</>) : (<><MapPin size={12} strokeWidth={1.75} /> Refresh</>)}
          </button>
          <button
            onClick={() => setFiltersOpen((o) => !o)}
            style={{
              padding: '5px 10px', borderRadius: '8px', border: '1px solid rgba(206, 205, 195,0.2)',
              background: 'rgba(206, 205, 195,0.05)', color: '#FFFFFF', fontSize: '12px', fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {filtersOpen ? '▴ Filters' : '▾ Filters'} ({plotStats.total})
          </button>
          <button
            onClick={() => setShowStations((s) => !s)}
            style={pillBtn(showStations)}
          >
            🚉 Stations
          </button>
        </div>

        <div style={{
          display: 'flex',
          gap: '8px',
          alignItems: 'center',
          background: 'rgba(28, 27, 26, 0.85)',
          padding: '6px 12px',
          borderRadius: '12px',
          backdropFilter: 'blur(12px)',
          width: '100%',
          boxSizing: 'border-box',
          flexWrap: 'wrap',
        }}>
          <div style={{ display: 'flex', gap: '4px' }}>
            <button
              onClick={() => setViewMode('flagged')}
              style={pillBtn(viewMode === 'flagged')}
            >
              Flagged ({flagVehicles.length})
            </button>
            <button
              onClick={() => setViewMode('fleet')}
              style={pillBtn(viewMode === 'fleet')}
            >
              Fleet ({vehicles.length})
            </button>
          </div>
        </div>

        <div style={{
          display: 'flex',
          gap: '8px',
          background: 'rgba(28, 27, 26, 0.85)',
          padding: '6px 12px',
          borderRadius: '12px',
          backdropFilter: 'blur(12px)',
        }}>
          <span style={{ color: '#b7b1a4', fontSize: '11px' }}>
            {basemapFailed
              ? 'Basemap unavailable — check connection'
              : mapError
              ? `Map layer error: ${mapError}`
              : `Showing ${plotStats.total}${
                  plotStats.plotted < plotStats.total
                    ? ` · ${plotStats.plotted} plotted · ${plotStats.total - plotStats.plotted} no GPS`
                    : ''
                }`}
          </span>
        </div>

        {filtersOpen && (
          <div style={{
            background: 'rgba(28, 27, 26, 0.92)',
            padding: '10px 12px',
            borderRadius: '12px',
            backdropFilter: 'blur(12px)',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            width: '100%',
            boxSizing: 'border-box',
          }}>
            {viewMode === 'flagged' ? (
              [
                ['COLLECT', 'Collect', '#d14d41'],
                ['INSPECT', 'Inspect', '#4385be'],
                ['SERVICE_ON_SITE', 'Service On Site', '#FFB020'],
                ['ADMIN_DOCK', 'Admin Dock', '#8b7ec8'],
              ].map(([key, label, color]) => (
                <label key={key} style={{
                  display: 'flex', alignItems: 'center', gap: '8px',
                  fontSize: '11px', fontWeight: 700, color: '#cecdc3',
                  cursor: 'pointer', userSelect: 'none',
                }}>
                  <input
                    type="checkbox"
                    checked={!!showStates[key]}
                    onChange={() => setShowStates((s) => ({ ...s, [key]: !s[key] }))}
                  />
                  <span style={{
                    width: '9px', height: '9px', borderRadius: '50%',
                    background: color, flexShrink: 0,
                  }} />
                  <span style={{ flex: 1 }}>{label}</span>
                  <span style={{ color: '#b7b1a4', fontWeight: 600 }}>{stateCounts[key]}</span>
                </label>
              ))
            ) : (
              <div style={{ fontSize: '10px', color: '#6f6e69' }}>
                State filters apply in Flagged view.
              </div>
            )}
            <label style={{
              display: 'flex', alignItems: 'center', gap: '8px',
              fontSize: '11px', fontWeight: 700, color: '#cecdc3',
              cursor: 'pointer', userSelect: 'none',
              borderTop: '1px solid rgba(206, 205, 195,0.1)', paddingTop: '6px',
            }}>
              <input
                type="checkbox"
                checked={showStations}
                onChange={() => setShowStations((s) => !s)}
              />
              <span style={{ flex: 1 }}>Show station docks</span>
              <span style={{ color: '#b7b1a4', fontWeight: 600 }}>{stations.length}</span>
            </label>
          </div>
        )}
      </div>

      <div style={{
        position: 'absolute',
        bottom: '16px',
        left: '20px',
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        background: 'rgba(28, 27, 26, 0.85)',
        padding: '10px 12px',
        borderRadius: '12px',
        backdropFilter: 'blur(12px)',
        zIndex: 30,
        fontSize: '10px',
        color: '#cecdc3',
      }}>
        {LEGEND.map(([color, label]) => (
          <div key={label} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{
              width: '10px', height: '10px', borderRadius: '50%',
              background: color, flexShrink: 0,
            }} />
            <span>{label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
