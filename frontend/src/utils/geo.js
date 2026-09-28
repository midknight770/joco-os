export function parseUtc(iso) {
  if (!iso) return null;
  const d = new Date(/Z$|[+-]\d\d:\d\d$/.test(iso) ? iso : iso + 'Z');
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatWhen(iso) {
  const d = parseUtc(iso);
  if (!d) return '—';
  return d.toLocaleString([], {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

// Keyless dark street tiles (Esri Dark Gray Canvas) — matches the app's dark
// map language. Returns the tile URL covering the point plus the exact pixel
// offset of the point inside it, so the marker lands precisely.
// Esri's tile URL order is /tile/{z}/{y}/{x}.
export function darkTile(lat, lng, zoom = 16) {
  if (lat == null || lng == null) return null;
  const z = zoom;
  const n = 2 ** z;
  const xf = ((lng + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const yf =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const x = Math.floor(xf);
  const y = Math.floor(yf);
  return {
    url:
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/' +
      `World_Dark_Gray_Base/MapServer/tile/${z}/${y}/${x}`,
    px: Math.round((xf - x) * 256),
    py: Math.round((yf - y) * 256),
    size: 256,
    zoom: z,
  };
}

export function gmapsLink(lat, lng, address) {
  if (lat != null && lng != null) {
    return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
  }
  if (address) return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
  return null;
}

export function googleStreetView(lat, lng) {
  if (lat == null || lng == null) return null;
  return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lng}`;
}
