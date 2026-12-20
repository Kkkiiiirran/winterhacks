import {
  outstanding,
  type CollectionPoint,
  type ItemType,
  type ShelterNeed,
} from "./index";
import {
  availableQuantity,
  capitalize,
  formatItemQuantity,
  inventoryFromPoint,
  normalizeItemName,
} from "./items";
import { compareNeedPriority, needColor, type NeedColor } from "./reconcile";

export type DistanceSource = "road" | "straight-line";

export interface PairDistance {
  pointId: string;
  shelterId: string;
  distanceKm: number;
  distanceSource: DistanceSource;
}

export interface Suggestion {
  suggestionId: string;
  needId: string;
  shelterId: string;
  shelterName: string;
  pointId: string;
  pointName: string;
  itemType: ItemType;
  itemName: string;
  qty: number;
  distanceKm: number;
  distanceSource: DistanceSource;
  urgent: boolean;
  color?: NeedColor;
  reason: string;
}

export interface UncoveredNeed {
  needId: string;
  shelterId: string;
  shelterName: string;
  itemType: ItemType;
  itemName: string;
  unmetQty: number;
  urgent: boolean;
  color?: NeedColor;
  reason: string;
}

export interface SuggestionResult {
  suggestions: Suggestion[];
  uncovered: UncoveredNeed[];
}

const EARTH_RADIUS_KM = 6371;

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

export function roundKm(distanceKm: number): number {
  return Math.round(distanceKm * 10) / 10;
}

function formatKm(distanceKm: number): string {
  return roundKm(distanceKm).toFixed(1);
}

function plural(itemType: ItemType, qty: number, itemName?: string): string {
  return formatItemQuantity(itemType, qty, itemName);
}

function distancePhrase(distanceKm: number, source: DistanceSource): string {
  const km = formatKm(distanceKm);
  return source === "road" ? `${km} km by road from the shelter` : `${km} km straight-line distance from the shelter`;
}

interface Edge {
  to: number;
  rev: number;
  capacity: number;
  cost: number;
  order: number;
}

class MinCostFlow {
  private graph: Edge[][];

  constructor(private size: number) {
    this.graph = Array.from({ length: size }, () => []);
  }

  addEdge(from: number, to: number, capacity: number, cost: number, order: number) {
    const forward: Edge = { to, rev: this.graph[to].length, capacity, cost, order };
    const backward: Edge = { to: from, rev: this.graph[from].length, capacity: 0, cost: -cost, order };
    this.graph[from].push(forward);
    this.graph[to].push(backward);
    return forward;
  }

  flow(source: number, sink: number): void {
    while (true) {
      const dist = Array<number>(this.size).fill(Number.POSITIVE_INFINITY);
      const prevNode = Array<number>(this.size).fill(-1);
      const prevEdge = Array<number>(this.size).fill(-1);
      dist[source] = 0;

      for (let iteration = 0; iteration < this.size - 1; iteration++) {
        let changed = false;
        for (let node = 0; node < this.size; node++) {
          if (!Number.isFinite(dist[node])) continue;
          for (let index = 0; index < this.graph[node].length; index++) {
            const edge = this.graph[node][index];
            if (edge.capacity <= 0) continue;
            const next = dist[node] + edge.cost;
            if (next < dist[edge.to] - 1e-9) {
              dist[edge.to] = next;
              prevNode[edge.to] = node;
              prevEdge[edge.to] = index;
              changed = true;
            }
          }
        }
        if (!changed) break;
      }

      if (!Number.isFinite(dist[sink])) return;

      let amount = Number.POSITIVE_INFINITY;
      for (let node = sink; node !== source; node = prevNode[node]) {
        amount = Math.min(amount, this.graph[prevNode[node]][prevEdge[node]].capacity);
      }
      for (let node = sink; node !== source; node = prevNode[node]) {
        const edge = this.graph[prevNode[node]][prevEdge[node]];
        edge.capacity -= amount;
        this.graph[node][edge.rev].capacity += amount;
      }
    }
  }
}

interface Allocation {
  pointIndex: number;
  needIndex: number;
  qty: number;
}

function allocateGroup(
  points: CollectionPoint[],
  needs: ShelterNeed[],
  remaining: number[],
  distanceOf: (point: CollectionPoint, need: ShelterNeed) => PairDistance,
): Allocation[] {
  if (points.length === 0 || needs.length === 0) return [];

  const source = 0;
  const pointOffset = 1;
  const needOffset = pointOffset + points.length;
  const sink = needOffset + needs.length;
  const network = new MinCostFlow(sink + 1);

  const sortedPointIndexes = points
    .map((_, index) => index)
    .sort((a, b) => points[a].pointId.localeCompare(points[b].pointId));
  const sortedNeedIndexes = needs
    .map((_, index) => index)
    .sort((a, b) => needs[a].needId.localeCompare(needs[b].needId));

  sortedPointIndexes.forEach((pointIndex, order) => {
    network.addEdge(source, pointOffset + pointIndex, Math.max(0, remaining[pointIndex]), 0, order);
  });

  sortedNeedIndexes.forEach((needIndex, order) => {
    const demand = outstanding(needs[needIndex].required, needs[needIndex].received, needs[needIndex].reserved);
    network.addEdge(needOffset + needIndex, sink, Math.max(0, demand), 0, points.length + order);
  });

  const links: Array<{ edge: Edge; pointIndex: number; needIndex: number; capacity: number }> = [];
  let order = points.length + needs.length;
  for (const pointIndex of sortedPointIndexes) {
    for (const needIndex of sortedNeedIndexes) {
      const demand = outstanding(
        needs[needIndex].required,
        needs[needIndex].received,
        needs[needIndex].reserved,
      );
      const capacity = Math.min(Math.max(0, remaining[pointIndex]), Math.max(0, demand));
      if (capacity <= 0) {
        order += 1;
        continue;
      }
      const distance = distanceOf(points[pointIndex], needs[needIndex]).distanceKm;
      const edge = network.addEdge(
        pointOffset + pointIndex,
        needOffset + needIndex,
        capacity,
        distance,
        order,
      );
      links.push({ edge, pointIndex, needIndex, capacity });
      order += 1;
    }
  }

  network.flow(source, sink);

  const allocations: Allocation[] = [];
  for (const link of links) {
    const qty = link.capacity - link.edge.capacity;
    if (qty > 0) {
      allocations.push({ pointIndex: link.pointIndex, needIndex: link.needIndex, qty });
      remaining[link.pointIndex] -= qty;
    }
  }
  return allocations;
}

export function buildSuggestions(
  inputPoints: CollectionPoint[],
  inputNeeds: ShelterNeed[],
  distances: PairDistance[],
): SuggestionResult {
  const points = [...inputPoints].sort((a, b) => a.pointId.localeCompare(b.pointId));
  const needs = [...inputNeeds].sort((a, b) => a.needId.localeCompare(b.needId));
  const distanceMap = new Map<string, PairDistance>();
  for (const distance of distances) {
    distanceMap.set(`${distance.pointId}|${distance.shelterId}`, distance);
  }

  const distanceOf = (point: CollectionPoint, need: ShelterNeed): PairDistance => {
    const stored = distanceMap.get(`${point.pointId}|${need.shelterId}`);
    if (stored && Number.isFinite(stored.distanceKm)) return stored;
    return {
      pointId: point.pointId,
      shelterId: need.shelterId,
      distanceKm: haversineKm(point.lat, point.lng, need.lat, need.lng),
      distanceSource: "straight-line",
    };
  };

  const suggestions: Suggestion[] = [];
  const supplied = new Map<string, number>();

  const itemTypes = [
    ...new Set([
      ...needs.map((need) => normalizeItemName(need.itemType)),
      ...points.flatMap((point) => Object.keys(inventoryFromPoint(point))),
    ]),
  ].sort((a, b) => a.localeCompare(b));

  for (const itemType of itemTypes) {
    const itemNeeds = needs.filter(
      (need) =>
        normalizeItemName(need.itemType) === itemType &&
        outstanding(need.required, need.received, need.reserved) > 0,
    );
    const remaining = points.map((point) =>
      Math.max(0, availableQuantity(inventoryFromPoint(point), itemType)),
    );

    for (const color of ["red", "amber"] as const) {
      const group = itemNeeds
        .filter((need) => (need.color ?? needColor(need)) === color)
        .sort((a, b) =>
          compareNeedPriority(
            { ...a, color: a.color ?? needColor(a) },
            { ...b, color: b.color ?? needColor(b) },
          ),
        );
      const allocations = allocateGroup(points, group, remaining, distanceOf);
      for (const allocation of allocations) {
        const point = points[allocation.pointIndex];
        const need = group[allocation.needIndex];
        const distance = distanceOf(point, need);
        supplied.set(need.needId, (supplied.get(need.needId) || 0) + allocation.qty);
        const label = (need.itemName || need.itemType).toLowerCase();
        const needIsRed = (need.color ?? needColor(need)) === "red";
        const opening = need.urgent
          ? `Urgent ${label} need at ${need.name}.`
          : needIsRed
            ? `Red ${label} need at ${need.name}, uncovered for longer than its cover window.`
            : `${capitalize(label)} need at ${need.name}.`;
        suggestions.push({
          suggestionId: `suggestion-${need.needId}-${point.pointId}`,
          needId: need.needId,
          shelterId: need.shelterId,
          shelterName: need.name,
          pointId: point.pointId,
          pointName: point.name,
          itemType: need.itemType,
          itemName: need.itemName || need.itemType,
          qty: allocation.qty,
          distanceKm: roundKm(distance.distanceKm),
          distanceSource: distance.distanceSource,
          urgent: need.urgent,
          color: need.color ?? needColor(need),
          reason: `${opening} Pick up ${plural(need.itemType, allocation.qty, need.itemName)} at ${point.name}, ${distancePhrase(distance.distanceKm, distance.distanceSource)}. This suggestion does not reserve stock.`,
        });
      }
    }
  }

  const needOrder = new Map<string, number>();
  [...needs]
    .sort((a, b) =>
      compareNeedPriority(
        { ...a, color: a.color ?? needColor(a) },
        { ...b, color: b.color ?? needColor(b) },
      ),
    )
    .forEach((need, index) => needOrder.set(need.needId, index));

  suggestions.sort((a, b) => {
    const byNeedOrder = (needOrder.get(a.needId) ?? 0) - (needOrder.get(b.needId) ?? 0);
    if (byNeedOrder !== 0) return byNeedOrder;
    if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
    return a.pointId.localeCompare(b.pointId);
  });

  const uncovered: UncoveredNeed[] = [];
  for (const need of [...needs].sort((a, b) =>
    compareNeedPriority(
      { ...a, color: a.color ?? needColor(a) },
      { ...b, color: b.color ?? needColor(b) },
    ),
  )) {
    const demand = outstanding(need.required, need.received, need.reserved);
    if (demand <= 0) continue;
    const unmetQty = demand - (supplied.get(need.needId) || 0);
    if (unmetQty <= 0) continue;
    uncovered.push({
      needId: need.needId,
      shelterId: need.shelterId,
      shelterName: need.name,
      itemType: need.itemType,
      itemName: need.itemName || need.itemType,
      unmetQty,
      urgent: need.urgent,
      color: need.color ?? needColor(need),
      reason: `${need.name} still has ${plural(need.itemType, unmetQty, need.itemName)} uncovered because matching ${(need.itemName || need.itemType).toLowerCase()} stock is not available.`,
    });
  }
  return { suggestions, uncovered };
}
