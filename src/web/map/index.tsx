// Map (Leaflet + raster tiles), the only module that imports leaflet. Popups and
// tooltips get DOM nodes built with textContent, never HTML strings (L1). A list of
// the same options is always shown, so the map is never the only way in (WCAG).
//
// OSM tile policy: web pages must send a Referer to the tile server, and the map must
// show the attribution with a link to the copyright page. The page itself keeps
// Referrer-Policy: no-referrer, so each tile image sets "strict-origin": the browser
// sends the app origin only. Board tokens live in the URL fragment, which a Referer
// never carries.
import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { cellOf, type Attribute, type Option, type Point } from "../../core/board";

export interface Located {
  id: string;
  title: string;
  address: string;
  point: Point;
}

/** The first location attribute that has a point, per option. */
export function locatedOptions(options: Option[], catalog: Attribute[]): Located[] {
  const keys = catalog.filter((a) => a.type === "location").map((a) => a.key);
  const out: Located[] = [];
  for (const o of options) {
    for (const k of keys) {
      const v = cellOf(o, k)?.value;
      if (v?.t === "location" && v.point) {
        out.push({ id: o.id, title: o.title, address: v.address, point: v.point });
        break;
      }
    }
  }
  return out;
}

function popupNode(l: Located): HTMLElement {
  const el = document.createElement("div");
  const b = document.createElement("strong");
  b.textContent = l.title;
  const p = document.createElement("div");
  p.textContent = `${l.address}${l.point.by === "geocoder" ? " (approx.)" : ""}`;
  el.append(b, p);
  return el;
}

/**
 * Leaflet takes the attribution as an HTML string. Build it as DOM and serialize it,
 * so the configured text is always escaped and only an https URL becomes a link.
 */
function attributionHtml(text: string, url: string): string {
  const el = document.createElement(/^https:\/\//.test(url) ? "a" : "span");
  el.textContent = text;
  if (el instanceof HTMLAnchorElement) el.href = url;
  return el.outerHTML;
}

export interface MapViewProps {
  located: Located[];
  tileUrl: string;
  attribution: string;
  /** The tile licence page. Only an https URL becomes a link. */
  attributionUrl: string;
  selected: string | null;
  onSelect: (id: string) => void;
  /** When set, the next map click places this option's pin. */
  placing: string | null;
  onPlace: (id: string, p: Point) => void;
}

export function MapView(p: MapViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const placing = useRef(p.placing);
  const onPlace = useRef(p.onPlace);
  const onSelect = useRef(p.onSelect);
  placing.current = p.placing;
  onPlace.current = p.onPlace;
  onSelect.current = p.onSelect;

  useEffect(() => {
    const m = L.map(host.current!, { center: [20, 0], zoom: 2, keyboard: true });
    L.tileLayer(p.tileUrl, { maxZoom: 19, referrerPolicy: "strict-origin" }).addTo(m);
    m.attributionControl.setPrefix(false);
    m.attributionControl.addAttribution(attributionHtml(p.attribution, p.attributionUrl));
    m.on("click", (e: L.LeafletMouseEvent) => {
      if (placing.current) onPlace.current(placing.current, { lat: e.latlng.lat, lng: e.latlng.lng, by: "user" });
    });
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
    };
  }, [p.tileUrl, p.attribution, p.attributionUrl]);

  useEffect(() => {
    const g = layer.current!;
    g.clearLayers();
    for (const l of p.located) {
      const mk = L.marker([l.point.lat, l.point.lng], { title: l.title, alt: l.title, keyboard: true });
      mk.bindPopup(popupNode(l));
      mk.on("click", () => onSelect.current(l.id));
      if (l.id === p.selected) mk.setZIndexOffset(1000);
      g.addLayer(mk);
    }
    if (p.located.length) map.current!.fitBounds(L.latLngBounds(p.located.map((l) => [l.point.lat, l.point.lng])), { padding: [24, 24], maxZoom: 15 });
  }, [p.located, p.selected]);

  return (
    <section aria-labelledby="map-h" className="map-section">
      <h2 id="map-h">Map</h2>
      {p.placing && <p role="status">Click the map to place the pin.</p>}
      <div ref={host} className="map" role="region" aria-label="Map of options" data-testid="map" />
      <h3>Options on the map</h3>
      {p.located.length === 0 ? (
        <p>No option has a location yet. Use “Find map locations” or place a pin by hand.</p>
      ) : (
        <ul className="map-list">
          {p.located.map((l) => (
            <li key={l.id}>
              <button type="button" aria-pressed={l.id === p.selected} onClick={() => p.onSelect(l.id)}>
                {l.title}
              </button>{" "}
              <span>{l.address}{l.point.by === "geocoder" ? " (approx.)" : " (pin placed by hand)"}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
