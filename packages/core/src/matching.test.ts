import { describe, expect, it } from "vitest";
import {
  SEED_NEEDS,
  SEED_POINTS,
  buildSuggestions,
  haversineKm,
  presentNeed,
  type CollectionPoint,
  type PairDistance,
  type ShelterNeed,
} from "./index";

function point(
  pointId: string,
  blanketAvailable: number,
  jacketAvailable: number,
  lat = 28.6,
  lng = 77.2,
): CollectionPoint {
  return {
    pointId,
    name: pointId,
    area: pointId,
    blanketAvailable,
    jacketAvailable,
    lat,
    lng,
    checkpoint: "LoggedAtPoint",
    checkpointLabel: "At collection point",
  } as CollectionPoint;
}

function need(
  needId: string,
  shelterId: string,
  itemType: "blanket" | "jacket",
  required: number,
  urgent: boolean,
): ShelterNeed {
  return presentNeed({
    needId,
    shelterId,
    name: shelterId,
    area: shelterId,
    itemType,
    required,
    received: 0,
    reserved: 0,
    urgent,
    lat: 28.55,
    lng: 77.25,
  });
}

function distance(
  pointId: string,
  shelterId: string,
  distanceKm: number,
  distanceSource: PairDistance["distanceSource"] = "road",
): PairDistance {
  return { pointId, shelterId, distanceKm, distanceSource };
}

const seedRoad: PairDistance[] = [
  distance("lajpat-nagar", "shelter-a", 4.3175),
  distance("karol-bagh", "shelter-a", 18.206),
  distance("lajpat-nagar", "shelter-b", 5.3516),
  distance("karol-bagh", "shelter-b", 11.1037),
];

describe("phase 2 matching", () => {
  it("computes Haversine distance between seed locations", () => {
    expect(haversineKm(28.5677, 77.2433, 28.5677, 77.2433)).toBe(0);
    expect(haversineKm(28.5677, 77.2433, 28.5494, 77.2501)).toBeCloseTo(2.14, 1);
    expect(haversineKm(28.6519, 77.1909, 28.5494, 77.2501)).toBeCloseTo(12.78, 1);
    expect(haversineKm(28.5677, 77.2433, 28.5892, 77.2507)).toBeCloseTo(2.5, 1);
    expect(haversineKm(28.6519, 77.1909, 28.5892, 77.2507)).toBeCloseTo(9.09, 1);
  });

  it("suggests the seed runs from road distances", () => {
    const result = buildSuggestions(SEED_POINTS, SEED_NEEDS, seedRoad);
    expect(result.suggestions.map((item) => [item.needId, item.pointId, item.qty, item.distanceKm, item.distanceSource])).toEqual([
      ["need-shelter-a-blanket", "lajpat-nagar", 12, 4.3, "road"],
      ["need-shelter-a-rice", "lajpat-nagar", 10, 4.3, "road"],
      ["need-shelter-b-jacket", "lajpat-nagar", 6, 5.4, "road"],
      ["need-shelter-b-jacket", "karol-bagh", 2, 11.1, "road"],
      ["need-shelter-b-soap bars", "lajpat-nagar", 6, 5.4, "road"],
    ]);
    expect(result.suggestions.find((item) => item.itemType === "rice")?.reason).toContain("Pick up 10 kg of rice");
    expect(result.uncovered).toEqual([]);
    expect(result.suggestions[0].reason).toBe(
      "Urgent blanket need at Shelter A. Pick up 12 blankets at Lajpat Nagar, 4.3 km by road from the shelter. This suggestion does not reserve stock.",
    );
    expect(result.suggestions[0].urgent).toBe(true);
    expect(result.suggestions[1].urgent).toBe(false);
  });

  it("uses straight-line distance when no road distance is supplied", () => {
    const result = buildSuggestions(SEED_POINTS, SEED_NEEDS, []);
    expect(result.suggestions[0]).toMatchObject({
      pointId: "lajpat-nagar",
      qty: 12,
      distanceKm: 2.1,
      distanceSource: "straight-line",
    });
    expect(result.suggestions[0].reason).toContain("2.1 km straight-line distance from the shelter");
  });

  it("does not use jacket stock for a blanket need", () => {
    const result = buildSuggestions(
      [point("jackets-only", 0, 30)],
      [need("blanket-need", "shelter-a", "blanket", 5, true)],
      [distance("jackets-only", "shelter-a", 1)],
    );
    expect(result.suggestions).toEqual([]);
    expect(result.uncovered).toMatchObject([{ needId: "blanket-need", unmetQty: 5, itemType: "blanket" }]);
  });

  it("does not use blanket stock for a jacket need", () => {
    const result = buildSuggestions(
      [point("blankets-only", 30, 0)],
      [need("jacket-need", "shelter-b", "jacket", 4, false)],
      [distance("blankets-only", "shelter-b", 1)],
    );
    expect(result.suggestions).toEqual([]);
    expect(result.uncovered[0].unmetQty).toBe(4);
  });

  it("gives scarce stock to an urgent need before a closer routine need", () => {
    const points = [point("near-routine", 5, 0)];
    const needs = [
      need("routine", "routine-shelter", "blanket", 5, false),
      need("urgent", "urgent-shelter", "blanket", 5, true),
    ];
    const result = buildSuggestions(points, needs, [
      distance("near-routine", "routine-shelter", 1),
      distance("near-routine", "urgent-shelter", 20),
    ]);
    expect(result.suggestions).toHaveLength(1);
    expect(result.suggestions[0]).toMatchObject({ needId: "urgent", qty: 5 });
    expect(result.uncovered).toMatchObject([{ needId: "routine", unmetQty: 5 }]);
  });

  it("chooses the lower quantity-weighted distance instead of each need's nearest point", () => {
    const points = [point("p1", 10, 0), point("p2", 10, 0)];
    const needs = [
      need("n1", "s1", "blanket", 10, false),
      need("n2", "s2", "blanket", 10, false),
    ];
    const distances = [
      distance("p1", "s1", 1),
      distance("p2", "s1", 2),
      distance("p1", "s2", 2),
      distance("p2", "s2", 10),
    ];

    const independentNearestCost = 10 * 1 + 10 * 10;
    const result = buildSuggestions(points, needs, distances);
    const optimizedCost = result.suggestions.reduce((sum, item) => {
      const pair = distances.find((entry) => entry.pointId === item.pointId && entry.shelterId === item.shelterId);
      return sum + item.qty * (pair?.distanceKm ?? 0);
    }, 0);

    expect(optimizedCost).toBeLessThan(independentNearestCost);
    expect(optimizedCost).toBe(40);
    expect(result.suggestions.map((item) => [item.needId, item.pointId, item.qty])).toEqual([
      ["n1", "p2", 10],
      ["n2", "p1", 10],
    ]);
  });

  it("splits a need across points and does not promise the same stock twice", () => {
    const points = [point("p1", 3, 0), point("p2", 4, 0)];
    const needs = [
      need("n1", "s1", "blanket", 5, false),
      need("n2", "s2", "blanket", 5, false),
    ];
    const result = buildSuggestions(points, needs, [
      distance("p1", "s1", 1),
      distance("p2", "s1", 3),
      distance("p1", "s2", 2),
      distance("p2", "s2", 2),
    ]);
    const byPoint = new Map<string, number>();
    for (const suggestion of result.suggestions) {
      byPoint.set(suggestion.pointId, (byPoint.get(suggestion.pointId) || 0) + suggestion.qty);
      expect(suggestion.qty).toBeGreaterThan(0);
    }
    expect(byPoint.get("p1")).toBeLessThanOrEqual(3);
    expect(byPoint.get("p2")).toBeLessThanOrEqual(4);
    const supplied = result.suggestions.reduce((sum, item) => sum + item.qty, 0);
    const unmet = result.uncovered.reduce((sum, item) => sum + item.unmetQty, 0);
    expect(supplied).toBe(7);
    expect(unmet).toBe(3);
  });

  it("returns the same allocation when inputs are reordered", () => {
    const points = [point("p2", 10, 0), point("p1", 10, 0)];
    const needs = [
      need("n2", "s2", "blanket", 10, false),
      need("n1", "s1", "blanket", 10, false),
    ];
    const distances = [
      distance("p1", "s1", 1),
      distance("p2", "s1", 1),
      distance("p1", "s2", 1),
      distance("p2", "s2", 1),
    ];
    const first = buildSuggestions(points, needs, distances);
    const second = buildSuggestions([...points].reverse(), [...needs].reverse(), [...distances].reverse());
    expect(second.suggestions).toEqual(first.suggestions);
    expect(first.suggestions.every((item) => !item.urgent)).toBe(true);
  });

  it("does not change the input stock while suggesting", () => {
    const points = SEED_POINTS.map((item) => ({ ...item }));
    buildSuggestions(points, SEED_NEEDS, seedRoad);
    expect(points.map((item) => [item.pointId, item.blanketAvailable, item.jacketAvailable])).toEqual(
      SEED_POINTS.map((item) => [item.pointId, item.blanketAvailable, item.jacketAvailable]),
    );
  });
});
