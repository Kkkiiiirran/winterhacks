import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";
import { ConflictError, NotFoundError, ValidationError } from "@blanket-run/core";
import {
  addPointStock,
  createClaim,
  createNeed,
  getBoard,
  getSuggestions,
  listActivity,
  listClaims,
  updateNeed,
} from "./store";
import {
  confirmPickup,
  deliver,
  issueNewDropCode,
  listDropCodes,
  markArrived,
  startTrip,
} from "./checkpoints";
import { cancelClaim, confirmReturn, runMaintenance } from "./lifecycle";

const corsHeaders = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "GET,POST,PATCH,OPTIONS",
};

function json(statusCode: number, body: unknown): APIGatewayProxyResultV2 {
  return {
    statusCode,
    headers: corsHeaders,
    body: JSON.stringify(body),
  };
}

function parseBody(event: APIGatewayProxyEventV2): unknown {
  if (!event.body) return undefined;
  const raw = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body;
  try {
    return JSON.parse(raw);
  } catch {
    throw new ValidationError("Request body must be valid JSON.");
  }
}

export async function route(
  method: string,
  path: string,
  body: unknown,
  query: Record<string, string | undefined> = {},
): Promise<APIGatewayProxyResultV2> {
  const cleanPath = path.replace(/\/+$/, "") || "/";

  if (method === "OPTIONS") {
    return { statusCode: 204, headers: corsHeaders, body: "" };
  }

  if (method === "GET" && (cleanPath === "/health" || cleanPath === "/")) {
    return json(200, { ok: true, service: "blanket-run", phase: 5 });
  }

  await runMaintenance();

  if (method === "GET" && cleanPath === "/board") {
    return json(200, await getBoard());
  }

  if (method === "GET" && cleanPath === "/suggestions") {
    return json(200, await getSuggestions());
  }

  if (method === "GET" && cleanPath === "/claims") {
    return json(200, { claims: await listClaims(query.volunteerName) });
  }

  if (method === "POST" && cleanPath === "/claims") {
    const result = await createClaim(body);
    return json(result.created ? 201 : 200, { claim: result.claim, replayed: !result.created });
  }

  if (method === "GET" && cleanPath === "/shelter/drop-codes") {
    return json(200, { dropCodes: await listDropCodes() });
  }

  const checkpointMatch = cleanPath.match(
    /^\/claims\/([^/]+)\/(pickup|transit|arrive|deliver|drop-code|cancel|return)$/,
  );
  if (method === "POST" && checkpointMatch) {
    const claimId = decodeURIComponent(checkpointMatch[1]);
    const action = checkpointMatch[2];
    if (action === "cancel") return json(200, { claim: await cancelClaim(claimId, body) });
    if (action === "return") return json(200, { claim: await confirmReturn(claimId, body) });
    if (action === "pickup") return json(200, { claim: await confirmPickup(claimId, body) });
    if (action === "transit") return json(200, { claim: await startTrip(claimId, body) });
    if (action === "arrive") return json(200, { claim: await markArrived(claimId, body) });
    if (action === "deliver") return json(200, { claim: await deliver(claimId, body) });
    return json(200, await issueNewDropCode(claimId));
  }

  if (method === "GET" && cleanPath === "/activity") {
    return json(200, { activity: await listActivity() });
  }

  const stockMatch = cleanPath.match(/^\/points\/([^/]+)\/stock$/);
  if (method === "POST" && stockMatch) {
    const pointId = decodeURIComponent(stockMatch[1]);
    return json(200, await addPointStock(pointId, body));
  }

  if (method === "POST" && cleanPath === "/needs") {
    return json(201, await createNeed(body));
  }

  const needMatch = cleanPath.match(/^\/needs\/([^/]+)$/);
  if (method === "PATCH" && needMatch) {
    const needId = decodeURIComponent(needMatch[1]);
    return json(200, await updateNeed(needId, body));
  }

  return json(404, { error: "Route not found." });
}

export async function handler(
  event: APIGatewayProxyEventV2 | { source?: string; "detail-type"?: string },
): Promise<APIGatewayProxyResultV2 | { ok: boolean; expired: number; aged: number }> {
  const scheduled = event as { source?: string; "detail-type"?: string };
  if (scheduled.source === "aws.events" || scheduled["detail-type"] === "Scheduled Event") {
    const result = await runMaintenance();
    return { ok: true, ...result };
  }
  event = event as APIGatewayProxyEventV2;
  const method = event.requestContext?.http?.method || "GET";
  const path = event.rawPath || "/";
  try {
    return await route(
      method,
      path,
      method === "GET" || method === "OPTIONS" ? undefined : parseBody(event),
      event.queryStringParameters || {},
    );
  } catch (error) {
    if (
      error instanceof ValidationError ||
      error instanceof ConflictError ||
      error instanceof NotFoundError
    ) {
      return json(error.status, { error: error.message });
    }
    console.error(error);
    return json(500, { error: "Something went wrong while updating the board." });
  }
}
