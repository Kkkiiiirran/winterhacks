import { beforeEach, describe, expect, it, vi } from "vitest";
import { SEED_NEEDS, SEED_POINTS } from "@blanket-run/core";

const sent: Array<{ name: string; input: unknown }> = [];
let cacheItems: unknown[] = [];
let cacheReadFails = false;

vi.mock("@aws-sdk/client-dynamodb", () => ({
  DynamoDBClient: class {},
}));

vi.mock("@aws-sdk/lib-dynamodb", () => {
  class ScanCommand {
    constructor(public input: unknown) {}
  }
  class PutCommand {
    constructor(public input: unknown) {}
  }
  return {
    ScanCommand,
    PutCommand,
    DynamoDBDocumentClient: {
      from: () => ({
        send: async (command: ScanCommand | PutCommand) => {
          sent.push({ name: command.constructor.name, input: command.input });
          if (command instanceof ScanCommand) {
            if (cacheReadFails) throw new Error("cache unavailable");
            return { Items: cacheItems };
          }
          return {};
        },
      }),
    },
  };
});

const { resolveDistances } = await import("./distances");

function roadResponse() {
  return new Response(
    JSON.stringify({
      code: "Ok",
      distances: [
        [18206, 11103.7],
        [4317.5, 5351.6],
      ],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

describe("road distances", () => {
  beforeEach(() => {
    sent.length = 0;
    cacheItems = [];
    cacheReadFails = false;
  });

  it("uses OSRM road distances and stores them in the cache", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(url).toContain("https://router.project-osrm.org/table/v1/driving/");
      expect(url).toContain("77.1909,28.6519;77.2433,28.5677");
      expect(url).toContain("annotations=distance");
      expect((init?.headers as Record<string, string>)["User-Agent"]).toContain("BlanketRun");
      return roadResponse();
    });

    const result = await resolveDistances(SEED_POINTS, SEED_NEEDS, { fetchImpl: fetchImpl as typeof fetch });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.osrmRequests).toBe(1);
    expect(
      result.distances
        .map((item) => [item.pointId, item.shelterId, Number(item.distanceKm.toFixed(1)), item.distanceSource])
        .sort(),
    ).toEqual([
      ["karol-bagh", "shelter-a", 18.2, "road"],
      ["karol-bagh", "shelter-b", 11.1, "road"],
      ["lajpat-nagar", "shelter-a", 4.3, "road"],
      ["lajpat-nagar", "shelter-b", 5.4, "road"],
    ]);
    expect(sent.filter((call) => call.name === "PutCommand")).toHaveLength(4);
  });

  it("reuses cached road distances without calling OSRM", async () => {
    cacheItems = [
      ["karol-bagh", "shelter-a", 28.6519, 77.1909, 28.5494, 77.2501, 18.206],
      ["karol-bagh", "shelter-b", 28.6519, 77.1909, 28.5892, 77.2507, 11.1037],
      ["lajpat-nagar", "shelter-a", 28.5677, 77.2433, 28.5494, 77.2501, 4.3175],
      ["lajpat-nagar", "shelter-b", 28.5677, 77.2433, 28.5892, 77.2507, 5.3516],
    ].map(([pointId, shelterId, pointLat, pointLng, shelterLat, shelterLng, distanceKm]) => ({
      distanceId: `${pointId}#${shelterId}`,
      pointId,
      shelterId,
      pointLat,
      pointLng,
      shelterLat,
      shelterLng,
      distanceKm,
      source: "road",
    }));
    const fetchImpl = vi.fn();
    const result = await resolveDistances(SEED_POINTS, SEED_NEEDS, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.cacheHits).toBe(4);
    expect(result.distances.every((item) => item.distanceSource === "road")).toBe(true);
  });

  it("falls back to straight-line distance when OSRM fails", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("network down");
    });
    const result = await resolveDistances(SEED_POINTS, SEED_NEEDS, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(result.distances.every((item) => item.distanceSource === "straight-line")).toBe(true);
    const lajpatToA = result.distances.find(
      (item) => item.pointId === "lajpat-nagar" && item.shelterId === "shelter-a",
    );
    expect(lajpatToA?.distanceKm).toBeCloseTo(2.14, 1);
    expect(sent.filter((call) => call.name === "PutCommand")).toHaveLength(0);
  });

  it("falls back when the road request times out", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    });
    const pending = resolveDistances(SEED_POINTS, SEED_NEEDS, { fetchImpl: fetchImpl as unknown as typeof fetch });
    await vi.advanceTimersByTimeAsync(2100);
    const result = await pending;
    vi.useRealTimers();
    expect(result.distances.every((item) => item.distanceSource === "straight-line")).toBe(true);
  });

  it("ignores a cached distance when coordinates changed", async () => {
    cacheItems = [
      {
        distanceId: "lajpat-nagar#shelter-a",
        pointId: "lajpat-nagar",
        shelterId: "shelter-a",
        pointLat: 10,
        pointLng: 10,
        shelterLat: 28.5494,
        shelterLng: 77.2501,
        distanceKm: 99,
        source: "road",
      },
    ];
    const fetchImpl = vi.fn(async () => roadResponse());
    const result = await resolveDistances(SEED_POINTS, SEED_NEEDS, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const lajpatToA = result.distances.find(
      (item) => item.pointId === "lajpat-nagar" && item.shelterId === "shelter-a",
    );
    expect(lajpatToA?.distanceKm).toBeCloseTo(4.3175, 3);
  });
});
