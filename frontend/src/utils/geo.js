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

// Keyless street-map snapshot (Esri World Street Map), centered on the point.
export function esriSnapshot(lat, lng) {
  const d = 0.0016;
  const bbox = `${lng - d},${lat - d},${lng + d},${lat + d}`;
  return (
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/export' +
    `?bbox=${bbox}&bboxSR=4326&imageSR=4326&size=480,210&format=jpg&f=image`
  );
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
