import React, { useEffect, useRef, useState, useMemo } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

const DARK_STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';

export default function LiveFleetMap({
  stations = [],
  vehicles = [],
  onSelectStation,
  onSelectVehicle,
  selectedStationId,
  selectedVehicleId
}) {
  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const stationMarkersRef = useRef([]);
  const vehiclesRef = useRef(vehicles);
  const [mapLoaded, setMapLoaded] = useState(false);

  useEffect(() => {
    vehiclesRef.current = vehicles;
  }, [vehicles]);

  // Log vehicle data
  useEffect(() => {
    console.log('🔍 LiveFleetMap received vehicles:', vehicles.length);
    if (vehicles.length > 0) {
      console.log('🔍 First vehicle:', vehicles[0]);
      console.log('🔍 Sample lat/lng:', vehicles[0].last_lat, vehicles[0].last_lng);
    }
  }, [vehicles]);

  // 1. Initialize Map
  useEffect(() => {
    if (!mapContainerRef.current) return;

    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: DARK_STYLE_URL,
      center: [-73.9712, 40.7505],
      zoom: 12.2,
      pitch: 35,
      bearing: -15,
      attributionControl: false
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'bottom-right');
    mapRef.current = map;

    map.on('load', () => {
      console.log('✅ Map load event fired');

      map.addSource('vehicles-source', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] }
      });

      // Soft glow behind each collect bike dot
      map.addLayer({
        id: 'vehicles-glow-layer',
        type: 'circle',
        source: 'vehicles-source',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 10, 16, 18],
          'circle-color': '#FF4D4D',
          'circle-opacity': 0.22,
          'circle-blur': 0.8
        }
      });

      // Sharp collect bike dot
      map.addLayer({
        id: 'vehicles-core-layer',
        type: 'circle',
        source: 'vehicles-source',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 6, 16, 10],
          'circle-color': '#FF4D4D',
          'circle-stroke-width': 1.5,
          'circle-stroke-color': '#ffffff'
        }
      });

      map.on('click', 'vehicles-core-layer', (e) => {
        if (!e.features || !e.features[0]) return;
        const props = e.features[0].properties;
        const latestVehicles = vehiclesRef.current || [];
        const fullBike = latestVehicles.find(v => String(v.id) === String(props.id) || v.name === props.name);
        if (fullBike && onSelectVehicle) onSelectVehicle(fullBike);
      });

      map.on('mouseenter', 'vehicles-core-layer', () => map.getCanvas().style.cursor = 'pointer');
      map.on('mouseleave', 'vehicles-core-layer', () => map.getCanvas().style.cursor = '');

      setMapLoaded(true);
      console.log('✅ Map loaded and layers added');
    });

    return () => { map.remove(); mapRef.current = null; };
  }, []);

  // 2. Update vehicle dots – direct mapping with fallback
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) {
      console.log('⏳ Map not ready');
      return;
    }

    const source = map.getSource('vehicles-source');
    if (!source) {
      console.log('❌ Source not found!');
      return;
    }

    console.log('🔵 Processing', vehicles.length, 'vehicles');

    const features = vehicles
      .map(v => {
        const lat = v.coordinates?.lat || v.last_lat;
        const lng = v.coordinates?.lng || v.last_lng;
        const finalLat = lat && lng ? lat : 40.7580;
        const finalLng = lat && lng ? lng : -73.9855;
        return {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [finalLng, finalLat] },
          properties: { id: v.id, name: v.name }
        };
      });

    console.log('🔵 Generated', features.length, 'features');
    source.setData({
      type: 'FeatureCollection',
      features
    });

    // Force repaint
    map.triggerRepaint();

    // Zoom to NYC center to see the cluster
    map.flyTo({ center: [-73.9712, 40.7505], zoom: 13.5 });

    console.log('✅ setData called, repaint triggered');
  }, [vehicles, mapLoaded]);

  // 3. Station markers (simplified)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    stationMarkersRef.current.forEach(m => m.remove());
    stationMarkersRef.current = [];

    stations.forEach(station => {
      const lat = station.lat || station.coordinates?.lat || station.position?.coordinates?.[1];
      const lng = station.lng || station.coordinates?.lng || station.position?.coordinates?.[0];
      if (!lat || !lng) return;

      const totalDocks = station.total_docks || station.ports?.length || 0;
      const occupiedPorts = station.ports?.filter(p => p.state === 'OCCUPIED').length || 0;

      const el = document.createElement('div');
      el.style.cssText = `
        display: flex; align-items: center; gap: 6px;
        background: rgba(15, 23, 42, 0.92);
        border: 2px solid #00E5FF;
        padding: 4px 9px; border-radius: 20px; cursor: pointer;
        box-shadow: 0 0 10px rgba(0, 229, 255, 0.35);
        backdrop-filter: blur(6px);
        pointer-events: auto;
      `;
      el.innerHTML = `
        <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:#00E5FF; box-shadow:0 0 6px #00E5FF;"></span>
        <span style="font-size:11px; font-weight:800; color:#FFFFFF;">${occupiedPorts}<span style="color:#64748B;">/</span>${totalDocks}</span>
      `;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        if (onSelectStation) onSelectStation(station);
      });
      const marker = new maplibregl.Marker({ element: el, offset: [0, 0] })
        .setLngLat([Number(lng), Number(lat)])
        .addTo(map);
      stationMarkersRef.current.push(marker);
    });
  }, [stations, selectedStationId]);

  // 4. FIT ALL – now includes vehicles
  const fitMapToData = () => {
    const map = mapRef.current;
    if (!map) return;
    const bounds = new maplibregl.LngLatBounds();
    stations.forEach(s => {
      const lat = s.lat || s.coordinates?.lat || s.position?.coordinates?.[1];
      const lng = s.lng || s.coordinates?.lng || s.position?.coordinates?.[0];
      if (lat && lng) bounds.extend([Number(lng), Number(lat)]);
    });
    vehicles.forEach(v => {
      const lat = v.coordinates?.lat || v.last_lat || 40.7580;
      const lng = v.coordinates?.lng || v.last_lng || -73.9855;
      bounds.extend([lng, lat]);
    });
    if (bounds.isEmpty()) {
      map.setCenter([-73.9712, 40.7505]);
      map.setZoom(12);
    } else {
      map.fitBounds(bounds, { padding: 50, maxZoom: 14 });
    }
  };

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', background: '#0a0e17' }}>
      <div ref={mapContainerRef} style={{ width: '100%', height: '100%' }} />
      <div style={{
        position: 'absolute',
        top: '16px',
        left: '20px',
        display: 'flex',
        gap: '8px',
        background: 'rgba(15, 23, 42, 0.85)',
        padding: '8px 12px',
        borderRadius: '12px',
        backdropFilter: 'blur(12px)',
        zIndex: 30
      }}>
        <button onClick={fitMapToData} style={{ padding: '5px 12px', borderRadius: '8px', border: '1px solid #D4FF00', background: 'rgba(212, 255, 0, 0.1)', color: '#D4FF00', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}>🎯 FIT ALL</button>
        <span style={{ color: '#94A3B8', fontSize: '11px', padding: '5px 8px' }}>Collects: {vehicles.length}</span>
      </div>
    </div>
  );
}