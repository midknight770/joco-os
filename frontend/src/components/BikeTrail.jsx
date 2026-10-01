import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Satellite, TriangleAlert } from "lucide-react";
import { parseUtc } from "../utils/geo.js";

const API_BASE = "/api/v1";
const BASEMAP_STYLES = [
  "https://tiles.openfreemap.org/styles/dark",
  "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
];
const WINDOWS = [
  ["1h", 1],
  ["6h", 6],
  ["24h", 24],
  ["7d", 168],
];
const RATES = [1, 4, 16];
const PLAY_BASE_MS = 24000;
const TRAIL_COLOR = [
  "interpolate",
  ["linear"],
  ["get", "speed"],
  0,
  "#4a4744",
  8,
  "#8f7f52",
  18,
  "#c99a3f",
  30,
  "#edb449",
];

const toMs = (iso) => {
  const d = parseUtc(iso);
  return d ? d.getTime() : 0;
};
const windowLabel = (h) => (WINDOWS.find(([, v]) => v === h) || [h + "h"])[0];
const fmtTime = (iso) => {
  const d = parseUtc(iso);
  return d ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
};
const fmtDay = (iso) => {
  const d = parseUtc(iso);
  return d ? d.toLocaleDateString([], { month: "short", day: "numeric" }) : "—";
};
function fmtDur(min) {
  if (min == null) return "";
  if (min < 60) return `${Math.round(min)}m`;
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return m ? `${h}h ${m}m` : `${h}h`;
}

function fitBounds(map, pts) {
  if (!pts.length) return;
  const lngs = pts.map((p) => p.lng);
  const lats = pts.map((p) => p.lat);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  if (maxLng - minLng < 1e-5 && maxLat - minLat < 1e-5) {
    map.easeTo({ center: [minLng, minLat], zoom: 15, duration: 500 });
  } else {
    map.fitBounds(
      [
        [minLng, minLat],
        [maxLng, maxLat],
      ],
      { padding: 46, duration: 650, maxZoom: 16 }
    );
  }
}

function ensureLayers(map) {
  if (map.getSource("trail")) return;
  const empty = { type: "FeatureCollection", features: [] };
  map.addSource("trail", { type: "geojson", data: empty });
  map.addSource("trail-gaps", { type: "geojson", data: empty });
  map.addSource("trail-events", { type: "geojson", data: empty });
  map.addSource("trail-start", { type: "geojson", data: empty });
  map.addLayer({
    id: "trail-gap-lines",
    type: "line",
    source: "trail-gaps",
    layout: { "line-cap": "butt" },
    paint: {
      "line-color": "#6f6e69",
      "line-width": 1.5,
      "line-opacity": 0.7,
      "line-dasharray": [2, 2],
    },
  });
  map.addLayer({
    id: "trail-ahead",
    type: "line",
    source: "trail",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#4a4744", "line-width": 2, "line-opacity": 0.5 },
  });
  map.addLayer({
    id: "trail-traveled",
    type: "line",
    source: "trail",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": TRAIL_COLOR, "line-width": 3, "line-opacity": 0.95 },
  });
  map.addLayer({
    id: "trail-event-dots",
    type: "circle",
    source: "trail-events",
    paint: {
      "circle-radius": 4,
      "circle-color": ["get", "color"],
      "circle-stroke-color": "#100f0f",
      "circle-stroke-width": 1.4,
      "circle-opacity": 0.95,
    },
  });
  map.addLayer({
    id: "trail-start-dot",
    type: "circle",
    source: "trail-start",
    paint: {
      "circle-radius": 5,
      "circle-color": "#100f0f",
      "circle-stroke-color": "#cecdc3",
      "circle-stroke-width": 2,
    },
  });
}

const BikeTrail = forwardRef(function BikeTrail({ bike, battery }, ref) {
  const bikeId = bike?.id;
  const [hours, setHours] = useState(24);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [mapReady, setMapReady] = useState(false);
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(4);

  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const markerRef = useRef(null);
  const markerAddedRef = useRef(false);
  const readyRef = useRef(false);
  const ptsRef = useRef([]);
  const idxRef = useRef(0);
  const rateRef = useRef(4);
  const rafRef = useRef(0);

  useEffect(() => {
    rateRef.current = rate;
  }, [rate]);

  useEffect(() => {
    if (!bikeId) return;
    let cancelled = false;
    setLoading(true);
    setError(false);
    setPlaying(false);
    fetch(`${API_BASE}/vehicles/${bikeId}/trail?hours=${hours}`)
      .then((r) => {
        if (!r.ok) throw new Error(`http ${r.status}`);
        return r.json();
      })
      .then((d) => {
        if (cancelled) return;
        setData(d);
        const n = d?.points?.length || 0;
        const end = n ? n - 1 : 0;
        idxRef.current = end;
        setIdx(end);
      })
      .catch(() => {
        if (!cancelled) {
          setData(null);
          setError(true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bikeId, hours, reloadKey]);

  useEffect(() => {
    if (mapRef.current || !containerRef.current) return;
    let styleIdx = 0;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: BASEMAP_STYLES[0],
      center: [-73.9712, 40.7505],
      zoom: 11,
      attributionControl: false,
      fadeDuration: 0,
    });
    mapRef.current = map;
    map.on("error", () => {
      if (!readyRef.current && styleIdx < BASEMAP_STYLES.length - 1) {
        styleIdx += 1;
        try {
          map.setStyle(BASEMAP_STYLES[styleIdx]);
        } catch (e) {}
      }
    });
    map.on("load", () => {
      readyRef.current = true;
      setMapReady(true);
    });
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      map.remove();
      mapRef.current = null;
      readyRef.current = false;
      setMapReady(false);
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    ensureLayers(map);
    const pts = data?.points || [];
    ptsRef.current = pts;

    const feats = [];
    const gapFeats = [];
    for (let i = 1; i < pts.length; i++) {
      const coords = [
        [pts[i - 1].lng, pts[i - 1].lat],
        [pts[i].lng, pts[i].lat],
      ];
      if (pts[i].seg !== pts[i - 1].seg) {
        gapFeats.push({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords } });
        continue;
      }
      feats.push({
        type: "Feature",
        properties: { i, speed: pts[i].speed_kmh ?? 0 },
        geometry: { type: "LineString", coordinates: coords },
      });
    }
    map.getSource("trail")?.setData({ type: "FeatureCollection", features: feats });
    map.getSource("trail-gaps")?.setData({ type: "FeatureCollection", features: gapFeats });
    const evFeats = (data?.events || [])
      .filter((e) => e.lat != null && e.lng != null)
      .map((e) => ({
        type: "Feature",
        properties: { color: e.color || "#b7b1a4", label: e.label },
        geometry: { type: "Point", coordinates: [e.lng, e.lat] },
      }));
    map.getSource("trail-events")?.setData({ type: "FeatureCollection", features: evFeats });

    const startFeats = pts.length
      ? [
          {
            type: "Feature",
            properties: {},
            geometry: { type: "Point", coordinates: [pts[0].lng, pts[0].lat] },
          },
        ]
      : [];
    map.getSource("trail-start")?.setData({ type: "FeatureCollection", features: startFeats });

    const anchor = pts.length ? pts[pts.length - 1] : (data?.last_position || data?.current || null);
    if (anchor) {
      if (!markerRef.current) {
        const el = document.createElement("div");
        el.className = "jo-trail-marker jo-trail-marker-muted";
        markerRef.current = new maplibregl.Marker({ element: el });
        markerAddedRef.current = false;
      }
      markerRef.current.getElement().className = pts.length
        ? "jo-trail-marker"
        : "jo-trail-marker jo-trail-marker-muted";
      markerRef.current.setLngLat([anchor.lng, anchor.lat]);
      if (!markerAddedRef.current) {
        markerRef.current.addTo(map);
        markerAddedRef.current = true;
      }
      if (pts.length) fitBounds(map, pts);
      else map.easeTo({ center: [anchor.lng, anchor.lat], zoom: 15, duration: 500 });
    }
  }, [data, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    const pts = ptsRef.current;
    if (!map || !mapReady || !pts.length) return;
    try {
      map.setFilter("trail-traveled", ["<=", ["get", "i"], idx]);
      map.setFilter("trail-ahead", [">", ["get", "i"], idx]);
    } catch (e) {}
    const p = pts[Math.min(idx, pts.length - 1)];
    if (p && markerRef.current) markerRef.current.setLngLat([p.lng, p.lat]);
    if (playing && p && idx % 6 === 0) {
      map.easeTo({ center: [p.lng, p.lat], duration: 400 });
    }
  }, [idx, mapReady, data, playing]);

  useEffect(() => {
    if (!playing) return;
    const pts = ptsRef.current;
    if (pts.length < 2) {
      setPlaying(false);
      return;
    }
    let from = idxRef.current >= pts.length - 1 ? 0 : idxRef.current;
    if (from === 0) {
      idxRef.current = 0;
      setIdx(0);
    }
    const start = performance.now();
    const tick = (now) => {
      const progress = (now - start) / (PLAY_BASE_MS / rateRef.current);
      const next = Math.min(pts.length - 1, from + Math.floor(progress * (pts.length - 1 - from)));
      if (next !== idxRef.current) {
        idxRef.current = next;
        setIdx(next);
      }
      if (next >= pts.length - 1) {
        setPlaying(false);
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [playing]);

  useImperativeHandle(
    ref,
    () => ({
      focusTime(iso) {
        const pts = ptsRef.current;
        if (!pts.length) return;
        const target = toMs(iso);
        let best = 0;
        let bestD = Infinity;
        for (let i = 0; i < pts.length; i++) {
          const d = Math.abs(toMs(pts[i].t) - target);
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
        setPlaying(false);
        idxRef.current = best;
        setIdx(best);
      },
    }),
    []
  );

  const pts = data?.points || [];
  const p = pts[Math.min(idx, pts.length - 1)] || null;

  const near = useMemo(() => {
    if (!p) return null;
    const t = toMs(p.t);
    let best = null;
    let bestD = Infinity;
    for (const c of data?.chapters || []) {
      const d = Math.abs(toMs(c.started_at) - t);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (best && bestD <= 5 * 60000) return best;
    let be = null;
    let beD = Infinity;
    for (const e of data?.events || []) {
      const d = Math.abs(toMs(e.t) - t);
      if (d < beD) {
        beD = d;
        be = e;
      }
    }
    if (be && beD <= 5 * 60000) return { label: be.label, color: be.color, kind: "event" };
    return null;
  }, [p, data]);

  const ticks = useMemo(() => {
    if (!pts.length) return [];
    const t0 = toMs(pts[0].t);
    const t1 = toMs(pts[pts.length - 1].t);
    const span = Math.max(1, t1 - t0);
    return (data?.events || [])
      .filter((e) => e.lat != null)
      .map((e) => ({ ...e, left: Math.min(100, Math.max(0, ((toMs(e.t) - t0) / span) * 100)) }));
  }, [pts, data]);

  const summary = data?.summary || {};
  const noTrail = !loading && (!pts.length);

  const stopScrub = useCallback((v) => {
    setPlaying(false);
    idxRef.current = v;
    setIdx(v);
  }, []);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: "4px", background: "var(--jo-surface-2)", borderRadius: "9px", padding: "3px" }}>
          {WINDOWS.map(([label, h]) => (
            <button
              key={label}
              onClick={() => setHours(h)}
              style={{
                border: "none",
                borderRadius: "7px",
                padding: "4px 10px",
                fontSize: "11px",
                fontWeight: 600,
                cursor: "pointer",
                background: hours === h ? "var(--jo-primary)" : "transparent",
                color: hours === h ? "var(--jo-primary-fg)" : "var(--jo-muted)",
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {pts.length > 0 && (
          <div style={{ display: "flex", gap: "10px", fontSize: "11px", color: "var(--jo-muted)", fontVariantNumeric: "tabular-nums" }}>
            <span><b style={{ color: "var(--jo-fg-strong)" }}>{summary.distance_km ?? 0}</b> km</span>
            <span>top <b style={{ color: "var(--jo-fg-strong)" }}>{summary.top_speed_kmh ?? 0}</b> km/h</span>
            <span><b style={{ color: "var(--jo-fg-strong)" }}>{summary.stop_count ?? 0}</b> {summary.stop_count === 1 ? "stop" : "stops"}</span>
            <span>{fmtDur(summary.moving_min)} moving</span>
            {summary.raw_point_count > 0 && (
              <span title={`${summary.track_point_count} track + ${summary.event_point_count} event GPS fixes, simplified to ${summary.point_count}`}>
                <b style={{ color: "var(--jo-fg-strong)" }}>{(summary.raw_point_count ?? 0).toLocaleString()}</b> pts
              </span>
            )}
          </div>
        )}
      </div>

      <div
        style={{
          position: "relative",
          height: "260px",
          borderRadius: "12px",
          overflow: "hidden",
          border: "1px solid var(--jo-border)",
          background: "var(--jo-bg)",
        }}
      >
        <div ref={containerRef} style={{ position: "absolute", inset: 0 }} />

        {loading && (
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--jo-muted)", fontSize: "11px", background: "linear-gradient(100deg, rgba(28,27,26,0.6) 30%, rgba(52,51,49,0.6) 50%, rgba(28,27,26,0.6) 70%)" }}>
            Loading trail…
          </div>
        )}

        {error && !loading && (
          <div
            style={{
              position: "absolute",
              left: "10px",
              right: "10px",
              bottom: "10px",
              display: "flex",
              alignItems: "center",
              gap: "10px",
              padding: "9px 12px",
              borderRadius: "10px",
              background: "color-mix(in srgb, var(--jo-bg) 82%, transparent)",
              backdropFilter: "blur(14px)",
              border: "1px solid var(--jo-border)",
              color: "var(--jo-fg)",
              fontSize: "11px",
            }}
          >
            <span style={{ display: "inline-flex", color: "var(--jo-warning)" }}><TriangleAlert size={16} strokeWidth={1.75} /></span>
            <span style={{ display: "flex", flexDirection: "column", gap: "1px", minWidth: 0 }}>
              <span style={{ fontWeight: 700, color: "var(--jo-warning)" }}>Fetch failed</span>
              <span style={{ fontSize: "10px", color: "var(--jo-muted)" }}>
                Backend unreachable — the trail may exist, we just couldn't load it.
              </span>
            </span>
            <button
              onClick={() => setReloadKey((k) => k + 1)}
              style={{ marginLeft: "auto", flexShrink: 0, padding: "6px 12px", borderRadius: "9px", border: "1px solid var(--jo-border-strong)", background: "var(--jo-surface-2)", color: "var(--jo-fg-strong)", fontSize: "11px", fontWeight: 700, cursor: "pointer" }}
            >
              Retry
            </button>
          </div>
        )}

        {noTrail && !error && (
          <div
            style={{
              position: "absolute",
              left: "10px",
              right: "10px",
              bottom: "10px",
              display: "flex",
              alignItems: "center",
              gap: "10px",
              padding: "9px 12px",
              borderRadius: "10px",
              background: "color-mix(in srgb, var(--jo-bg) 82%, transparent)",
              backdropFilter: "blur(14px)",
              border: "1px solid var(--jo-border)",
              color: "var(--jo-fg)",
              fontSize: "11px",
            }}
          >
            <span style={{ display: "inline-flex", color: "var(--jo-subtle)" }}><Satellite size={16} strokeWidth={1.75} /></span>
            <span style={{ display: "flex", flexDirection: "column", gap: "1px", minWidth: 0 }}>
              <span>No GPS trail in the last {windowLabel(hours)}.</span>
              {data?.last_position?.at ? (
                <span style={{ fontSize: "10px", color: "var(--jo-muted)" }}>
                  Last known position · {fmtDay(data.last_position.at)} {fmtTime(data.last_position.at)}
                </span>
              ) : (
                <span style={{ fontSize: "10px", color: "var(--jo-muted)" }}>No known position for this bike yet.</span>
              )}
            </span>
            {data?.last_position?.at && data?.suggested_hours && (
              <button
                onClick={() => setHours(data.suggested_hours)}
                style={{ marginLeft: "auto", flexShrink: 0, padding: "6px 12px", borderRadius: "9px", border: "1px solid var(--jo-border-strong)", background: "var(--jo-surface-2)", color: "var(--jo-fg-strong)", fontSize: "11px", fontWeight: 700, cursor: "pointer" }}
              >
                Show last activity ({windowLabel(data.suggested_hours)})
              </button>
            )}
          </div>
        )}

        {!noTrail && p && (
          <div
            style={{
              position: "absolute",
              left: "10px",
              right: "10px",
              bottom: "10px",
              display: "flex",
              alignItems: "center",
              gap: "12px",
              padding: "8px 12px",
              borderRadius: "10px",
              background: "color-mix(in srgb, var(--jo-bg) 78%, transparent)",
              backdropFilter: "blur(14px)",
              border: "1px solid var(--jo-border)",
              fontSize: "11px",
              fontVariantNumeric: "tabular-nums",
              color: "var(--jo-fg)",
            }}
          >
            <span className="jo-mono" style={{ color: "var(--jo-subtle)" }}>{fmtDay(p.t)}</span>
            <span className="jo-mono" style={{ fontWeight: 700, color: "var(--jo-fg-strong)" }}>{fmtTime(p.t)}</span>
            <span className="jo-mono"><b style={{ color: "var(--jo-fg-strong)" }}>{p.speed_kmh ?? 0}</b> km/h</span>
            {battery != null && <span className="jo-mono"><b style={{ color: "var(--jo-fg-strong)" }}>{battery}%</b> battery</span>}
            {near && (
              <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: "6px", color: "var(--jo-fg-strong)" }}>
                <span style={{ width: "7px", height: "7px", borderRadius: "50%", background: near.color || "var(--jo-primary)" }} />
                {near.label}{near.duration_min ? ` · ${fmtDur(near.duration_min)}` : ""}
              </span>
            )}
          </div>
        )}
      </div>

      {!noTrail && (
        <>
          <div style={{ position: "relative", padding: "2px 0 0" }}>
            <div style={{ position: "absolute", left: 0, right: 0, top: "9px", height: "3px", borderRadius: "2px", background: "var(--jo-surface-3)" }} />
            <div
              style={{
                position: "absolute",
                left: 0,
                top: "9px",
                height: "3px",
                borderRadius: "2px",
                width: `${pts.length > 1 ? (idx / (pts.length - 1)) * 100 : 0}%`,
                background: "var(--jo-primary)",
              }}
            />
            {ticks.map((e, i) => (
              <span
                key={i}
                title={e.label}
                style={{ position: "absolute", left: `calc(${e.left}% - 1.5px)`, top: "7px", width: "3px", height: "7px", borderRadius: "2px", background: e.color || "var(--jo-muted)", opacity: 0.85 }}
              />
            ))}
            <input
              type="range"
              className="jo-trail-range"
              min={0}
              max={Math.max(0, pts.length - 1)}
              value={idx}
              onChange={(e) => stopScrub(Number(e.target.value))}
              style={{ position: "relative", width: "100%", margin: 0, background: "transparent", appearance: "none", height: "21px", cursor: "pointer" }}
            />
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <button
              onClick={() => setPlaying((v) => !v)}
              style={{ display: "inline-flex", alignItems: "center", gap: "6px", padding: "5px 12px", borderRadius: "9px", border: "1px solid var(--jo-border)", background: playing ? "var(--jo-primary)" : "var(--jo-surface-2)", color: playing ? "var(--jo-primary-fg)" : "var(--jo-fg)", fontSize: "11px", fontWeight: 700, cursor: "pointer" }}
            >
              {playing ? "❚❚ Pause" : "▶ Play"}
            </button>
            <div style={{ display: "flex", gap: "3px", background: "var(--jo-surface-2)", borderRadius: "8px", padding: "2px" }}>
              {RATES.map((r) => (
                <button
                  key={r}
                  onClick={() => setRate(r)}
                  style={{ border: "none", borderRadius: "6px", padding: "3px 8px", fontSize: "10.5px", fontWeight: 700, cursor: "pointer", background: rate === r ? "var(--jo-surface-3)" : "transparent", color: rate === r ? "var(--jo-fg-strong)" : "var(--jo-muted)" }}
                >
                  {r}×
                </button>
              ))}
            </div>
            {summary.gap_count > 0 && (
              <span style={{ fontSize: "10px", color: "var(--jo-muted)" }}>· {summary.gap_count} GPS gap{summary.gap_count > 1 ? "s" : ""} (dotted)</span>
            )}
          </div>

          {(data?.chapters || []).length > 0 && (
            <div style={{ display: "flex", gap: "8px", overflowX: "auto", paddingBottom: "4px" }}>
              {data.chapters.map((c, i) => (
                <button
                  key={i}
                  onClick={() => {
                    const ptsNow = ptsRef.current;
                    if (!ptsNow.length) return;
                    const target = toMs(c.started_at);
                    let best = 0;
                    let bestD = Infinity;
                    for (let k = 0; k < ptsNow.length; k++) {
                      const d = Math.abs(toMs(ptsNow[k].t) - target);
                      if (d < bestD) {
                        bestD = d;
                        best = k;
                      }
                    }
                    stopScrub(best);
                  }}
                  style={{ flex: "0 0 auto", display: "flex", flexDirection: "column", gap: "2px", minWidth: "104px", textAlign: "left", padding: "7px 10px", borderRadius: "9px", border: "1px solid var(--jo-border)", background: "var(--jo-surface-2)", cursor: "pointer" }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "11px", fontWeight: 700, color: "var(--jo-fg-strong)" }}>
                    <span style={{ width: "7px", height: "7px", borderRadius: "50%", background: c.color || "var(--jo-primary)" }} />
                    {c.label}
                  </span>
                  {c.station_name && (
                    <span style={{ fontSize: "9.5px", color: "var(--jo-muted)", maxWidth: "168px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {c.station_name}
                    </span>
                  )}
                  <span className="jo-mono" style={{ fontSize: "10px", color: "var(--jo-subtle)" }}>
                    {fmtTime(c.started_at)}
                    {c.duration_min ? ` · ${fmtDur(c.duration_min)}` : ""}
                  </span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
});

export default BikeTrail;
