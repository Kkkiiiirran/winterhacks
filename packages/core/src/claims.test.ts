import { describe, expect, it } from "vitest";
import {
  ConflictError,
  SEED_NEEDS,
  ValidationError,
  assertRequiredCoversCommitments,
  buildClaim,
  findClaimableSuggestion,
  parseClaimRequest,
  pickupDeadline,
  type Suggestion,
} from "./index";

const suggestion: Suggestion = {
  suggestionId: "suggestion-need-shelter-a-blanket-lajpat-nagar",
  needId: "need-shelter-a-blanket",
  shelterId: "shelter-a",
  shelterName: "Shelter A",
  pointId: "lajpat-nagar",
  pointName: "Lajpat Nagar",
  itemType: "blanket",
  itemName: "blanket",
  qty: 12,
  distanceKm: 4.3,
  distanceSource: "road",
  urgent: true,
  reason: "Urgent blanket need at Shelter A.",
};

const request = {
  suggestionId: suggestion.suggestionId,
  needId: suggestion.needId,
  pointId: suggestion.pointId,
  itemType: "blanket",
  qty: 12,
  volunteerName: "Volunteer 1",
  idempotencyKey: "key-1",
};

describe("phase 3 claims", () => {
  it("accepts a valid claim request and trims the volunteer name", () => {
    const parsed = parseClaimRequest({ ...request, volunteerName: "  Volunteer 1  " });
    expect(parsed.volunteerName).toBe("Volunteer 1");
    expect(parsed.qty).toBe(12);
  });

  it("rejects a missing volunteer name, idempotency key, or invalid quantity", () => {
    expect(() => parseClaimRequest({ ...request, volunteerName: " " })).toThrow(ValidationError);
    expect(() => parseClaimRequest({ ...request, volunteerName: "v".repeat(61) })).toThrow(ValidationError);
    expect(() => parseClaimRequest({ ...request, idempotencyKey: "" })).toThrow(ValidationError);
    expect(() => parseClaimRequest({ ...request, qty: 0 })).toThrow(ValidationError);
    expect(() => parseClaimRequest({ ...request, itemType: " " })).toThrow(ValidationError);
    expect(parseClaimRequest({ ...request, itemType: "Jacket " }).itemType).toBe("jacket");
    expect(parseClaimRequest({ ...request, itemType: "Soap  Bars" }).itemType).toBe("soap bars");
  });

  it("sets the pickup deadline 2 hours after the claim", () => {
    expect(pickupDeadline("2026-12-20T12:00:00.000Z")).toBe("2026-12-20T14:00:00.000Z");
    const claim = buildClaim("claim-1", parseClaimRequest(request), suggestion, "2026-12-20T12:00:00.000Z");
    expect(claim.checkpoint).toBe("Reserved");
    expect(claim.checkpointLabel).toBe("Reserved for pickup");
    expect(claim.pickupBy).toBe("2026-12-20T14:00:00.000Z");
  });

  it("matches a claim to the current suggestion", () => {
    expect(findClaimableSuggestion([suggestion], parseClaimRequest(request), SEED_NEEDS)).toEqual(suggestion);
  });

  it("rejects a claim whose suggestion is no longer current", () => {
    expect(() => findClaimableSuggestion([], parseClaimRequest(request), SEED_NEEDS)).toThrow(
      "This run is no longer available. Refresh to see the latest suggestions.",
    );
    expect(() =>
      findClaimableSuggestion([suggestion], parseClaimRequest({ ...request, qty: 5 }), SEED_NEEDS),
    ).toThrow(ConflictError);
  });

  it("rejects a claim whose item type does not match the shelter need", () => {
    expect(() =>
      findClaimableSuggestion([suggestion], parseClaimRequest({ ...request, itemType: "jacket" }), SEED_NEEDS),
    ).toThrow("The claim item type must match the shelter need.");
  });

  it("rejects a required quantity below received plus reserved", () => {
    expect(() => assertRequiredCoversCommitments(11, 0, 12)).toThrow(
      "Required quantity cannot be lower than the quantity already received or reserved.",
    );
    expect(() => assertRequiredCoversCommitments(5, 4, 2)).toThrow(ValidationError);
    expect(() => assertRequiredCoversCommitments(12, 0, 12)).not.toThrow();
  });
});
