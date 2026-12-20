import { describe, expect, it } from "vitest";
import { buildSuggestions } from "./matching";
import { presentNeed, SEED_POINTS, type ShelterNeed } from "./index";
import { ConflictError, ValidationError } from "./errors";
import {
  canCancel,
  canConfirmReturn,
  checkpointAfterDelivery,
  checkpointAfterReturn,
  isPickupExpired,
  needColor,
  parseRequiredQuantity,
  reconcileNeed,
  returnInstruction,
} from "./reconcile";

function claim(
  claimId: string,
  claimedAt: string,
  checkpoint: string,
  qty: number,
  extra: Partial<{ qtyDeliver: number; qtyReturn: number; returnConfirmed: boolean; receivedAt: string }> = {},
) {
  return { claimId, needId: "need-1", claimedAt, checkpoint, qty, ...extra };
}

describe("mid-route reconciliation", () => {
  const need = { needId: "need-1", required: 12, received: 0 };

  it("releases part of an unpicked claim and keeps it reserved", () => {
    const result = reconcileNeed(need, [claim("c1", "2026-12-20T10:00:00Z", "Reserved", 12)], 7);
    expect(result.adjustments[0]).toMatchObject({
      checkpoint: "Reserved",
      qtyDeliver: 7,
      qtyReturn: 0,
      released: 5,
    });
    expect(result.needReserved).toBe(7);
  });

  it("cancels an unpicked claim when none of it is needed", () => {
    const result = reconcileNeed(need, [claim("c1", "2026-12-20T10:00:00Z", "Reserved", 12)], 0);
    expect(result.adjustments[0]).toMatchObject({
      checkpoint: "Cancelled",
      checkpointLabel: "Cancelled because the shelter need changed",
      qtyDeliver: 0,
      released: 12,
    });
    expect(result.needReserved).toBe(0);
  });

  it("splits a claim in transit into delivery and return quantities", () => {
    const result = reconcileNeed(
      { needId: "need-1", required: 10, received: 0 },
      [claim("rice", "2026-12-20T10:00:00Z", "InTransit", 10)],
      6,
    );
    expect(result.adjustments[0]).toMatchObject({
      checkpoint: "InTransit",
      qtyDeliver: 6,
      qtyReturn: 4,
      returnAdded: 4,
      released: 0,
    });
    expect(result.needReserved).toBe(6);
    expect(
      returnInstruction({
        itemType: "rice",
        itemName: "rice",
        qty: 10,
        qtyDeliver: 6,
        qtyReturn: 4,
        pointName: "Lajpat Nagar",
      }),
    ).toBe("Deliver 6 kg of rice, return 4 kg of rice to Lajpat Nagar");
  });

  it("moves a picked-up claim to return pending when nothing remains to deliver", () => {
    const result = reconcileNeed(need, [claim("c1", "2026-12-20T10:00:00Z", "PickedUp", 12)], 0);
    expect(result.adjustments[0]).toMatchObject({
      checkpoint: "ReturnPending",
      checkpointLabel: "Return to collection point",
      qtyDeliver: 0,
      qtyReturn: 12,
    });
  });

  it("keeps the oldest claim's quantity and reduces the newer claim first", () => {
    const result = reconcileNeed(
      { needId: "need-1", required: 10, received: 0 },
      [
        claim("newer", "2026-12-20T11:00:00Z", "Reserved", 4),
        claim("older", "2026-12-20T10:00:00Z", "InTransit", 6),
      ],
      7,
    );
    const older = result.adjustments.find((item) => item.claimId === "older")!;
    const newer = result.adjustments.find((item) => item.claimId === "newer")!;
    expect(older.qtyDeliver).toBe(6);
    expect(newer.qtyDeliver).toBe(1);
    expect(newer.released).toBe(3);
    expect(result.needReserved).toBe(7);
  });

  it("does not restore quantities when the need increases later", () => {
    const result = reconcileNeed(
      need,
      [claim("c1", "2026-12-20T10:00:00Z", "InTransit", 12, { qtyDeliver: 7, qtyReturn: 5 })],
      12,
    );
    expect(result.adjustments[0]).toMatchObject({ qtyDeliver: 7, qtyReturn: 5, returnAdded: 0 });
  });

  it("rejects a required quantity below what was received and allows zero", () => {
    expect(() => reconcileNeed({ needId: "need-1", required: 12, received: 6 }, [], 5)).toThrow(
      "Required quantity cannot be lower than the quantity already received.",
    );
    expect(parseRequiredQuantity(0)).toBe(0);
    expect(parseRequiredQuantity("0")).toBe(0);
    expect(() => parseRequiredQuantity(-1)).toThrow(ValidationError);
  });

  it("ignores received claims", () => {
    const result = reconcileNeed(
      { needId: "need-1", required: 12, received: 12 },
      [claim("done", "2026-12-20T10:00:00Z", "Received", 12)],
      12,
    );
    expect(result.adjustments).toEqual([]);
  });
});

describe("cancellation, expiry, and returns", () => {
  it("allows cancellation only while reserved", () => {
    expect(() => canCancel("Reserved")).not.toThrow();
    expect(() => canCancel("PickedUp")).toThrow("Cannot cancel while this run is picked up.");
    expect(() => canCancel("InTransit")).toThrow(ConflictError);
  });

  it("expires reserved claims at the pickup deadline", () => {
    const reserved = { checkpoint: "Reserved", pickupBy: "2026-12-20T14:00:00.000Z" };
    expect(isPickupExpired(reserved, "2026-12-20T13:59:59.000Z")).toBe(false);
    expect(isPickupExpired(reserved, "2026-12-20T14:00:00.000Z")).toBe(true);
    expect(isPickupExpired({ ...reserved, checkpoint: "PickedUp" }, "2026-12-20T18:00:00.000Z")).toBe(false);
  });

  it("rejects return confirmation when nothing is waiting or it was already confirmed", () => {
    expect(() => canConfirmReturn({ checkpoint: "InTransit", qtyReturn: 0 })).toThrow(
      "This run has no items waiting to be returned.",
    );
    expect(() =>
      canConfirmReturn({ checkpoint: "Returned", qtyReturn: 4, returnConfirmed: true }),
    ).toThrow("This return has already been confirmed.");
    expect(() => canConfirmReturn({ checkpoint: "ReturnPending", qtyReturn: 4 })).not.toThrow();
  });

  it("chooses checkpoints after delivery and return", () => {
    expect(checkpointAfterDelivery({ qtyReturn: 4 })).toBe("ReturnPending");
    expect(checkpointAfterDelivery({ qtyReturn: 4, returnConfirmed: true })).toBe("Received");
    expect(checkpointAfterDelivery({ qtyReturn: 0 })).toBe("Received");
    expect(
      checkpointAfterReturn({ checkpoint: "ReturnPending", receivedAt: "2026-12-20T12:00:00Z", qty: 10, qtyDeliver: 6 }),
    ).toBe("Returned");
    expect(checkpointAfterReturn({ checkpoint: "InTransit", qty: 10, qtyDeliver: 6 })).toBe("InTransit");
  });
});

describe("need colors", () => {
  const now = "2026-12-20T12:00:00.000Z";

  it("marks urgent outstanding needs red, recent routine needs amber, and covered needs green", () => {
    expect(needColor({ outstanding: 5, urgent: true, uncoveredSince: now }, now)).toBe("red");
    expect(needColor({ outstanding: 5, urgent: false, uncoveredSince: "2026-12-20T08:00:00.000Z" }, now)).toBe("amber");
    expect(needColor({ outstanding: 5, urgent: false, uncoveredSince: "2026-12-20T05:59:00.000Z" }, now)).toBe("red");
    expect(needColor({ outstanding: 0, urgent: true, uncoveredSince: "2026-12-19T00:00:00.000Z" }, now)).toBe("green");
  });

  it("uses a 3 hour cover window for urgent needs", () => {
    expect(needColor({ outstanding: 1, urgent: true, uncoveredSince: "2026-12-20T11:00:00.000Z" }, now)).toBe("red");
  });
});

describe("red-first matching", () => {
  function need(id: string, shelterId: string, urgent: boolean, uncoveredSince: string, required: number): ShelterNeed {
    return presentNeed(
      {
        needId: id,
        shelterId,
        name: shelterId === "shelter-a" ? "Shelter A" : "Shelter B",
        area: "Delhi",
        itemType: "blanket",
        itemName: "blanket",
        required,
        received: 0,
        reserved: 0,
        urgent,
        uncoveredSince,
        lat: shelterId === "shelter-a" ? 28.5494 : 28.5892,
        lng: 77.2501,
      },
      "2026-12-20T12:00:00.000Z",
    );
  }

  it("serves an aged red need before a newer amber need when stock is limited", () => {
    const aged = need("need-b-blanket", "shelter-b", false, "2026-12-20T04:00:00.000Z", 20);
    const recent = need("need-a-blanket", "shelter-a", false, "2026-12-20T11:00:00.000Z", 20);
    expect(aged.color).toBe("red");
    expect(recent.color).toBe("amber");
    const points = SEED_POINTS.map((point) => ({
      ...point,
      inventory: { blanket: { itemName: "blanket", available: point.pointId === "lajpat-nagar" ? 20 : 0, reserved: 0, inTransit: 0 } },
    }));
    const result = buildSuggestions(points, [recent, aged], []);
    expect(result.suggestions[0].needId).toBe("need-b-blanket");
    expect(result.suggestions[0].qty).toBe(20);
    expect(result.suggestions.some((item) => item.needId === "need-a-blanket")).toBe(false);
  });
});
