import { useEffect, useMemo, useState } from "react";
import { CircleMarker, MapContainer, Polyline, Popup, TileLayer, Tooltip, useMap } from "react-leaflet";
import type { LatLngBoundsExpression } from "leaflet";
import {
  checkpointLabel,
  colorLabel,
  deliverQuantity,
  formatItemQuantity,
  inventoryList,
  type Claim,
  type NeedColor,
} from "@blanket-run/core";
import type { Board } from "./api";
import "leaflet/dist/leaflet.css";

const COLOR_HEX: Record<NeedColor, string> = {
  red: "#e5484d",
  amber: "#f0a326",
  green: "#2fa36b",
};

const ACTIVE_CHECKPOINTS = new Set(["Reserved", "PickedUp", "InTransit", "Arrived", "ReturnPending"]);

function FitBounds({ bounds }: { bounds: LatLngBoundsExpression }) {
  const map = useMap();
  useEffect(() => {
    map.fitBounds(bounds, { padding: [32, 32] });
  }, [map, bounds]);
  return null;
}

function shelterColor(colors: NeedColor[]): NeedColor {
  if (colors.includes("red")) return "red";
  if (colors.includes("amber")) return "amber";
  return "green";
}

export function MapView({ board }: { board: Board | null }) {
  const [tilesFailed, setTilesFailed] = useState(false);

  const points = board?.points ?? [];
  const needs = board?.needs ?? [];
  const suggestions = board?.suggestions ?? [];
  const shelters = useMemo(() => {
    const grouped = new Map<string, { shelterId: string; name: string; area: string; lat: number; lng: number; needs: typeof needs }>();
    for (const need of needs) {
      const current = grouped.get(need.shelterId) ?? {
        shelterId: need.shelterId,
        name: need.name,
        area: need.area,
        lat: Number(need.lat),
        lng: Number(need.lng),
        needs: [],
      };
      current.needs.push(need);
      grouped.set(need.shelterId, current);
    }
    return [...grouped.values()];
  }, [needs]);

  const pointById = useMemo(() => new Map(points.map((point) => [point.pointId, point])), [points]);
  const shelterById = useMemo(() => new Map(shelters.map((shelter) => [shelter.shelterId, shelter])), [shelters]);

  const bounds = useMemo<LatLngBoundsExpression>(() => {
    const locations: Array<[number, number]> = [
      ...points.map((point) => [Number(point.lat), Number(point.lng)] as [number, number]),
      ...shelters.map((shelter) => [shelter.lat, shelter.lng] as [number, number]),
    ].filter(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng));
    if (locations.length === 0) return [[28.54, 77.18], [28.66, 77.26]];
    return locations;
  }, [points, shelters]);

  function claimLabel(claim: Claim) {
    return `${claim.volunteerName}: ${formatItemQuantity(claim.itemType, deliverQuantity(claim), claim.itemName)} · ${claim.checkpointLabel || checkpointLabel(claim.checkpoint)}`;
  }

  return (
    <section className="panel map-panel" aria-label="Map">
      <div className="section-title">
        <h3>
          <span className="section-icon pink">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z" />
              <circle cx="12" cy="9.5" r="2.5" />
            </svg>
          </span>
          Supply &amp; Need Map
        </h3>
      </div>
      <p className="muted small">
        Collection points, shelters, and suggested runs. Shelter markers use the color of their most urgent need.
      </p>
      {tilesFailed && (
        <p className="banner bad" role="status">
          Map tiles could not be loaded. The lists below still show every location and distance.
        </p>
      )}
      <div className="map-frame" data-testid="map">
        <MapContainer center={[28.6, 77.22]} zoom={12} scrollWheelZoom={false} className="leaflet-map">
          <TileLayer
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            eventHandlers={{ tileerror: () => setTilesFailed(true) }}
          />
          <FitBounds bounds={bounds} />

          {suggestions.map((suggestion) => {
            const point = pointById.get(suggestion.pointId);
            const shelter = shelterById.get(suggestion.shelterId);
            if (!point || !shelter) return null;
            const label = `Suggested: ${formatItemQuantity(suggestion.itemType, suggestion.qty, suggestion.itemName)}, ${suggestion.distanceKm.toFixed(1)} km`;
            return (
              <Polyline
                key={`suggestion-${suggestion.suggestionId}`}
                positions={[
                  [Number(point.lat), Number(point.lng)],
                  [shelter.lat, shelter.lng],
                ]}
                pathOptions={{ color: "#3b82f6", weight: 3, dashArray: "8 8", opacity: 0.75 }}
              >
                <Tooltip sticky>{label}</Tooltip>
                <Popup>
                  <strong>Suggested run</strong>
                  <br />
                  {suggestion.pointName} to {suggestion.shelterName}
                  <br />
                  {label}
                </Popup>
              </Polyline>
            );
          })}

          {points.map((point) => (
            <CircleMarker
              key={point.pointId}
              center={[Number(point.lat), Number(point.lng)]}
              radius={11}
              pathOptions={{ color: "#ffffff", weight: 2, fillColor: "#e94f8a", fillOpacity: 1 }}
            >
              <Tooltip direction="top" offset={[0, -8]} permanent>
                {point.name}
              </Tooltip>
              <Popup>
                <strong>{point.name}</strong>
                <br />
                Collection point · {point.area}
                <ul className="map-popup-list">
                  {inventoryList(point.inventory ?? {}).map((entry) => (
                    <li key={entry.itemType}>
                      {entry.itemName}: available {entry.available}, reserved {entry.reserved}, in transit {entry.inTransit}
                    </li>
                  ))}
                </ul>
              </Popup>
            </CircleMarker>
          ))}

          {shelters.map((shelter) => {
            const color = shelterColor(shelter.needs.map((need) => need.color ?? (need.urgent ? "red" : "amber")));
            return (
              <CircleMarker
                key={shelter.shelterId}
                center={[shelter.lat, shelter.lng]}
                radius={12}
                pathOptions={{ color: "#ffffff", weight: 2, fillColor: COLOR_HEX[color], fillOpacity: 1 }}
              >
                <Tooltip direction="bottom" offset={[0, 8]} permanent>
                  {shelter.name} · {colorLabel(color)}
                </Tooltip>
                <Popup>
                  <strong>{shelter.name}</strong>
                  <br />
                  Shelter · {shelter.area}
                  <ul className="map-popup-list">
                    {shelter.needs.map((need) => (
                      <li key={need.needId}>
                        {formatItemQuantity(need.itemType, need.required, need.itemName)} needed, outstanding {need.outstanding} ·{" "}
                        {colorLabel(need.color)}
                      </li>
                    ))}
                  </ul>
                </Popup>
              </CircleMarker>
            );
          })}
        </MapContainer>
      </div>
      <div className="map-legend" aria-label="Map legend">
        <span><i className="legend-dot point" /> Collection point</span>
        <span><i className="legend-dot red" /> Red need</span>
        <span><i className="legend-dot amber" /> Amber need</span>
        <span><i className="legend-dot green" /> Covered</span>
        <span><i className="legend-line suggestion" /> Suggested run</span>
      </div>
    </section>
  );
}
