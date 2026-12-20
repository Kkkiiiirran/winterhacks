import {
  ConflictError,
  ValidationError,
  parseItemType,
  parsePositiveInteger,
  type ItemType,
  type ShelterNeed,
} from "./index";
import type { DistanceSource, Suggestion } from "./matching";
import { normalizeItemName } from "./items";
import { checkpointLabel, type Checkpoint } from "./checkpoints";

export const PICKUP_WINDOW_MS = 2 * 60 * 60 * 1000;
export const CHECKPOINT_RESERVED = "Reserved" as const;
export const CHECKPOINT_RESERVED_LABEL = "Reserved for pickup" as const;

export const STALE_SUGGESTION_MESSAGE =
  "This run is no longer available. Refresh to see the latest suggestions.";

export interface Claim {
  claimId: string;
  volunteerName: string;
  suggestionId: string;
  needId: string;
  shelterId: string;
  shelterName: string;
  pointId: string;
  pointName: string;
  itemType: ItemType;
  itemName: string;
  qty: number;
  checkpoint: Checkpoint;
  checkpointLabel: string;
  claimedAt: string;
  pickupBy: string;
  idempotencyKey: string;
  distanceKm: number;
  distanceSource: DistanceSource;
  pickedUpAt?: string;
  inTransitAt?: string;
  arrivedAt?: string;
  receivedAt?: string;
  failedCodeAttempts?: number;
  codeLocked?: boolean;
  qtyDeliver?: number;
  qtyReturn?: number;
  returnConfirmed?: boolean;
  cancelledAt?: string;
  expiredAt?: string;
  returnedAt?: string;
  returnInstruction?: string | null;
}

export interface ClaimRequest {
  suggestionId: string;
  needId: string;
  pointId: string;
  itemType: ItemType;
  qty: number;
  volunteerName: string;
  idempotencyKey: string;
}

function requiredText(value: unknown, message: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError(message);
  }
  const text = value.trim();
  if (text.length > maxLength) {
    throw new ValidationError(message);
  }
  return text;
}

export function parseClaimRequest(body: unknown): ClaimRequest {
  if (!body || typeof body !== "object") {
    throw new ValidationError("Request body is required.");
  }
  const input = body as Record<string, unknown>;
  return {
    suggestionId: requiredText(input.suggestionId, "Suggestion is required.", 200),
    needId: requiredText(input.needId, "Shelter need is required.", 200),
    pointId: requiredText(input.pointId, "Collection point is required.", 200),
    itemType: parseItemType(input.itemType),
    qty: parsePositiveInteger(input.qty, "Quantity"),
    volunteerName: requiredText(
      input.volunteerName,
      "Volunteer name is required and must be 60 characters or fewer.",
      60,
    ),
    idempotencyKey: requiredText(
      input.idempotencyKey,
      "Idempotency key is required and must be 200 characters or fewer.",
      200,
    ),
  };
}

export function pickupDeadline(claimedAt: string | Date): string {
  const time = claimedAt instanceof Date ? claimedAt.getTime() : new Date(claimedAt).getTime();
  if (Number.isNaN(time)) {
    throw new ValidationError("Claim time is invalid.");
  }
  return new Date(time + PICKUP_WINDOW_MS).toISOString();
}

export function findClaimableSuggestion(
  suggestions: Suggestion[],
  request: ClaimRequest,
  needs: ShelterNeed[],
): Suggestion {
  const need = needs.find((item) => item.needId === request.needId);
  if (need && normalizeItemName(need.itemType) !== normalizeItemName(request.itemType)) {
    throw new ConflictError("The claim item type must match the shelter need.");
  }

  const suggestion = suggestions.find((item) => item.suggestionId === request.suggestionId);
  if (
    !suggestion ||
    suggestion.needId !== request.needId ||
    suggestion.pointId !== request.pointId ||
    normalizeItemName(suggestion.itemType) !== normalizeItemName(request.itemType) ||
    suggestion.qty !== request.qty
  ) {
    throw new ConflictError(STALE_SUGGESTION_MESSAGE);
  }
  if (!need || normalizeItemName(need.itemType) !== normalizeItemName(suggestion.itemType)) {
    throw new ConflictError("The claim item type must match the shelter need.");
  }
  return suggestion;
}

export function sameClaimRequest(claim: Claim, request: ClaimRequest): boolean {
  return (
    claim.suggestionId === request.suggestionId &&
    claim.needId === request.needId &&
    claim.pointId === request.pointId &&
    claim.itemType === request.itemType &&
    claim.qty === request.qty &&
    claim.volunteerName === request.volunteerName
  );
}

export function assertRequiredCoversCommitments(required: number, received: number, reserved: number) {
  if (required < received + reserved) {
    throw new ValidationError(
      "Required quantity cannot be lower than the quantity already received or reserved.",
    );
  }
}

export function buildClaim(
  claimId: string,
  request: ClaimRequest,
  suggestion: Suggestion,
  claimedAt: string,
): Claim {
  return {
    claimId,
    volunteerName: request.volunteerName,
    suggestionId: suggestion.suggestionId,
    needId: suggestion.needId,
    shelterId: suggestion.shelterId,
    shelterName: suggestion.shelterName,
    pointId: suggestion.pointId,
    pointName: suggestion.pointName,
    itemType: suggestion.itemType,
    itemName: suggestion.itemName || suggestion.itemType,
    qty: suggestion.qty,
    checkpoint: CHECKPOINT_RESERVED,
    checkpointLabel: checkpointLabel(CHECKPOINT_RESERVED),
    claimedAt,
    pickupBy: pickupDeadline(claimedAt),
    idempotencyKey: request.idempotencyKey,
    distanceKm: suggestion.distanceKm,
    distanceSource: suggestion.distanceSource,
    qtyDeliver: suggestion.qty,
    qtyReturn: 0,
    returnConfirmed: false,
  };
}
