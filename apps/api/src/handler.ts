import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";
import { ConflictError, NotFoundError, ValidationError } from "@blanket-run/core";
import {
  addPointStock,
  createClaim,
  createNeed,
  getBoard,
  getStoredClaim,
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
import {
  getClaimBrief,
  getPublicAppeal,
  getPublicNeed,
  getSuggestionBrief,
  listAlerts,
  listGaps,
  listPrices,
  openAppeal,
  updatePrice,
} from "./sharing";
import { AuthError, requireAccount, type Account, type AccountRole } from "./auth";

const corsHeaders = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Allow-Methods": "GET,POST,PATCH,PUT,OPTIONS",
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

function withActor(body: unknown, role: AccountRole): Record<string, unknown> {
  const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  return { ...input, actorRole: role };
}

async function requireOwnClaim(claimId: string, account: Account) {
  if (account.role !== "volunteer") return;
  const claim = await getStoredClaim(claimId);
  if (!claim) throw new NotFoundError("Claim not found.");
  const ownerId = claim.volunteerId;
  const owns = ownerId ? ownerId === account.sub : claim.volunteerName === account.name;
  if (!owns) {
    throw new AuthError(403, "This run belongs to another volunteer. You can update only the runs you claimed.");
  }
}

export async function route(
  method: string,
  path: string,
  body: unknown,
  query: Record<string, string | undefined> = {},
  headers: Record<string, string | undefined> = {},
): Promise<APIGatewayProxyResultV2> {
  const cleanPath = path.replace(/\/+$/, "") || "/";

  if (method === "OPTIONS") {
    return { statusCode: 204, headers: corsHeaders, body: "" };
  }

  if (method === "GET" && (cleanPath === "/health" || cleanPath === "/")) {
    return json(200, { ok: true, service: "blanket-run", phase: 6 });
  }

  if (method === "GET" && cleanPath === "/auth/me") {
    const account = await requireAccount(headers, ["coordinator", "shelter", "volunteer"]);
    return json(200, { account: { name: account.name, email: account.email, role: account.role } });
  }

  await runMaintenance();

  if (method === "GET" && cleanPath === "/board") {
    const [board, gaps, alerts] = await Promise.all([getBoard(), listGaps(), listAlerts()]);
    return json(200, { ...board, gaps, alerts: alerts.alerts });
  }

  if (method === "GET" && cleanPath === "/alerts") {
    return json(200, await listAlerts());
  }

  const publicNeedMatch = cleanPath.match(/^\/public\/needs\/([^/]+)$/);
  if (method === "GET" && publicNeedMatch) {
    return json(200, await getPublicNeed(decodeURIComponent(publicNeedMatch[1])));
  }

  const publicAppealMatch = cleanPath.match(/^\/public\/appeals\/([^/]+)$/);
  if (method === "GET" && publicAppealMatch) {
    return json(200, await getPublicAppeal(decodeURIComponent(publicAppealMatch[1])));
  }

  const appealMatch = cleanPath.match(/^\/appeals\/([^/]+)$/);
  if (method === "POST" && appealMatch) {
    await requireAccount(headers, ["coordinator", "shelter"]);
    return json(201, await openAppeal(decodeURIComponent(appealMatch[1])));
  }

  if (method === "GET" && cleanPath === "/prices") {
    return json(200, await listPrices());
  }

  const priceMatch = cleanPath.match(/^\/prices\/([^/]+)$/);
  if (method === "PUT" && priceMatch) {
    await requireAccount(headers, ["coordinator", "shelter"]);
    return json(200, await updatePrice(priceMatch[1], body));
  }

  const claimBriefMatch = cleanPath.match(/^\/claims\/([^/]+)\/brief$/);
  if (method === "GET" && claimBriefMatch) {
    return json(200, await getClaimBrief(decodeURIComponent(claimBriefMatch[1])));
  }

  const suggestionBriefMatch = cleanPath.match(/^\/suggestions\/([^/]+)\/brief$/);
  if (method === "GET" && suggestionBriefMatch) {
    return json(200, await getSuggestionBrief(decodeURIComponent(suggestionBriefMatch[1])));
  }

  if (method === "GET" && cleanPath === "/suggestions") {
    return json(200, await getSuggestions());
  }

  if (method === "GET" && cleanPath === "/claims") {
    return json(200, { claims: await listClaims(query.volunteerName) });
  }

  if (method === "POST" && cleanPath === "/claims") {
    const account = await requireAccount(headers, ["volunteer"]);
    const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const result = await createClaim({ ...input, volunteerName: account.name }, account.sub);
    return json(result.created ? 201 : 200, { claim: result.claim, replayed: !result.created });
  }

  if (method === "GET" && cleanPath === "/shelter/drop-codes") {
    await requireAccount(headers, ["coordinator", "shelter"]);
    return json(200, { dropCodes: await listDropCodes() });
  }

  const checkpointMatch = cleanPath.match(
    /^\/claims\/([^/]+)\/(pickup|transit|arrive|deliver|drop-code|cancel|return)$/,
  );
  if (method === "POST" && checkpointMatch) {
    const claimId = decodeURIComponent(checkpointMatch[1]);
    const action = checkpointMatch[2];
    if (action === "return") {
      const account = await requireAccount(headers, ["coordinator", "shelter"]);
      return json(200, { claim: await confirmReturn(claimId, withActor(body, account.role)) });
    }
    if (action === "drop-code") {
      await requireAccount(headers, ["coordinator", "shelter"]);
      return json(200, await issueNewDropCode(claimId));
    }
    if (action === "cancel" || action === "pickup") {
      const account = await requireAccount(headers, ["coordinator", "shelter", "volunteer"]);
      await requireOwnClaim(claimId, account);
      if (action === "cancel") return json(200, { claim: await cancelClaim(claimId, withActor(body, account.role)) });
      return json(200, { claim: await confirmPickup(claimId, withActor(body, account.role)) });
    }
    const account = await requireAccount(headers, ["volunteer"]);
    await requireOwnClaim(claimId, account);
    if (action === "transit") return json(200, { claim: await startTrip(claimId, withActor(body, account.role)) });
    if (action === "arrive") return json(200, { claim: await markArrived(claimId, withActor(body, account.role)) });
    return json(200, { claim: await deliver(claimId, body) });
  }

  if (method === "GET" && cleanPath === "/activity") {
    await requireAccount(headers, ["coordinator", "shelter"]);
    return json(200, { activity: await listActivity() });
  }

  const stockMatch = cleanPath.match(/^\/points\/([^/]+)\/stock$/);
  if (method === "POST" && stockMatch) {
    await requireAccount(headers, ["coordinator", "shelter"]);
    const pointId = decodeURIComponent(stockMatch[1]);
    return json(200, await addPointStock(pointId, body));
  }

  if (method === "POST" && cleanPath === "/needs") {
    await requireAccount(headers, ["coordinator", "shelter"]);
    return json(201, await createNeed(body));
  }

  const needMatch = cleanPath.match(/^\/needs\/([^/]+)$/);
  if (method === "PATCH" && needMatch) {
    await requireAccount(headers, ["coordinator", "shelter"]);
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
      event.headers || {},
    );
  } catch (error) {
    if (
      error instanceof ValidationError ||
      error instanceof ConflictError ||
      error instanceof NotFoundError ||
      error instanceof AuthError
    ) {
      return json(error.status, { error: error.message });
    }
    console.error(error);
    return json(500, { error: "Something went wrong while updating the board." });
  }
}
