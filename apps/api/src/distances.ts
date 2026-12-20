import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import {
  haversineKm,
  type CollectionPoint,
  type PairDistance,
  type ShelterNeed,
} from "@blanket-run/core";

const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1";
const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region }));

const OSRM_TABLE_URL = "https://router.project-osrm.org/table/v1/driving";
const OSRM_TIMEOUT_MS = 2000;

export function distanceTableName() {
  return process.env.DISTANCES_TABLE || "blanket-run-distances";
}

interface CachedDistance {
  distanceId: string;
  pointId: string;
  shelterId: string;
  pointLat: number;
  pointLng: number;
  shelterLat: number;
  shelterLng: number;
  distanceKm: number;
  source: "road";
  fetchedAt: string;
}

export interface DistanceLookup {
  distances: PairDistance[];
  osrmRequests: number;
  cacheHits: number;
}

function distanceId(pointId: string, shelterId: string) {
  return `${pointId}#${shelterId}`;
}

function sameCoordinate(a: number, b: number) {
  return Math.abs(Number(a) - Number(b)) < 1e-6;
}

function shelterLocations(needs: ShelterNeed[]) {
  const shelters = new Map<string, { shelterId: string; lat: number; lng: number }>();
  for (const need of [...needs].sort((a, b) => a.needId.localeCompare(b.needId))) {
    if (!shelters.has(need.shelterId)) {
      shelters.set(need.shelterId, {
        shelterId: need.shelterId,
        lat: Number(need.lat),
        lng: Number(need.lng),
      });
    }
  }
  return [...shelters.values()].sort((a, b) => a.shelterId.localeCompare(b.shelterId));
}

async function readCache(): Promise<Map<string, CachedDistance>> {
  const cached = new Map<string, CachedDistance>();
  try {
    let startKey: Record<string, unknown> | undefined;
    do {
      const result = await doc.send(
        new ScanCommand({
          TableName: distanceTableName(),
          ExclusiveStartKey: startKey,
          ConsistentRead: true,
        }),
      );
      for (const item of (result.Items || []) as CachedDistance[]) {
        cached.set(item.distanceId, item);
      }
      startKey = result.LastEvaluatedKey;
    } while (startKey);
  } catch (error) {
    console.warn("Distance cache could not be read.", error);
  }
  return cached;
}

async function writeCache(entry: CachedDistance) {
  try {
    await doc.send(
      new PutCommand({
        TableName: distanceTableName(),
        Item: entry,
      }),
    );
  } catch (error) {
    console.warn("Distance cache could not be written.", error);
  }
}

async function fetchRoadMatrix(
  points: CollectionPoint[],
  shelters: Array<{ shelterId: string; lat: number; lng: number }>,
  fetchImpl: typeof fetch,
): Promise<Array<Array<number | null>> | null> {
  const locations = [
    ...points.map((point) => `${point.lng},${point.lat}`),
    ...shelters.map((shelter) => `${shelter.lng},${shelter.lat}`),
  ];
  const sources = points.map((_, index) => index).join(";");
  const destinations = shelters.map((_, index) => points.length + index).join(";");
  const url = `${OSRM_TABLE_URL}/${locations.join(";")}?sources=${sources}&destinations=${destinations}&annotations=distance`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OSRM_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "BlanketRun/2.0 (winter relief shared board)",
        Accept: "application/json",
      },
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { code?: string; distances?: Array<Array<number | null>> };
    if (body.code !== "Ok" || !Array.isArray(body.distances)) return null;
    return body.distances;
  } catch (error) {
    console.warn("OSRM road distance request failed; using straight-line distance.", error instanceof Error ? error.message : error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveDistances(
  inputPoints: CollectionPoint[],
  needs: ShelterNeed[],
  options: { fetchImpl?: typeof fetch } = {},
): Promise<DistanceLookup> {
  const points = [...inputPoints].sort((a, b) => a.pointId.localeCompare(b.pointId));
  const shelters = shelterLocations(needs);
  const distances: PairDistance[] = [];
  if (points.length === 0 || shelters.length === 0) {
    return { distances, osrmRequests: 0, cacheHits: 0 };
  }

  const cache = await readCache();
  const missing: Array<{ point: CollectionPoint; shelter: { shelterId: string; lat: number; lng: number } }> = [];
  let cacheHits = 0;

  for (const point of points) {
    for (const shelter of shelters) {
      const cached = cache.get(distanceId(point.pointId, shelter.shelterId));
      if (
        cached &&
        cached.source === "road" &&
        Number.isFinite(Number(cached.distanceKm)) &&
        sameCoordinate(cached.pointLat, point.lat) &&
        sameCoordinate(cached.pointLng, point.lng) &&
        sameCoordinate(cached.shelterLat, shelter.lat) &&
        sameCoordinate(cached.shelterLng, shelter.lng)
      ) {
        cacheHits += 1;
        distances.push({
          pointId: point.pointId,
          shelterId: shelter.shelterId,
          distanceKm: Number(cached.distanceKm),
          distanceSource: "road",
        });
      } else {
        missing.push({ point, shelter });
      }
    }
  }

  let osrmRequests = 0;
  let matrix: Array<Array<number | null>> | null = null;
  if (missing.length > 0) {
    osrmRequests = 1;
    matrix = await fetchRoadMatrix(points, shelters, options.fetchImpl || fetch);
  }

  const pointIndex = new Map(points.map((point, index) => [point.pointId, index]));
  const shelterIndex = new Map(shelters.map((shelter, index) => [shelter.shelterId, index]));

  for (const pair of missing) {
    const row = matrix?.[pointIndex.get(pair.point.pointId) ?? -1];
    const metres = row?.[shelterIndex.get(pair.shelter.shelterId) ?? -1];
    if (typeof metres === "number" && Number.isFinite(metres) && metres >= 0) {
      const distanceKm = metres / 1000;
      distances.push({
        pointId: pair.point.pointId,
        shelterId: pair.shelter.shelterId,
        distanceKm,
        distanceSource: "road",
      });
      await writeCache({
        distanceId: distanceId(pair.point.pointId, pair.shelter.shelterId),
        pointId: pair.point.pointId,
        shelterId: pair.shelter.shelterId,
        pointLat: Number(pair.point.lat),
        pointLng: Number(pair.point.lng),
        shelterLat: Number(pair.shelter.lat),
        shelterLng: Number(pair.shelter.lng),
        distanceKm,
        source: "road",
        fetchedAt: new Date().toISOString(),
      });
    } else {
      distances.push({
        pointId: pair.point.pointId,
        shelterId: pair.shelter.shelterId,
        distanceKm: haversineKm(pair.point.lat, pair.point.lng, pair.shelter.lat, pair.shelter.lng),
        distanceSource: "straight-line",
      });
    }
  }

  return { distances, osrmRequests, cacheHits };
}
