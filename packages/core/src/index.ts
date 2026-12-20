export * from "./matching";
export * from "./claims";
export * from "./items";
export * from "./errors";
export * from "./checkpoints";
export * from "./reconcile";
export * from "./appeals";
export * from "./copy";

import { ValidationError } from "./errors";
import {
  inventoryFromPoint,
  type Inventory,
  type ItemType,
} from "./items";
import {
  compareNeedPriority,
  needColor,
  uncoveredHours,
  type NeedColor,
} from "./reconcile";

export const CHECKPOINT_AT_POINT = "LoggedAtPoint";
export const CHECKPOINT_AT_POINT_LABEL = "At collection point";

export interface CollectionPoint {
  pointId: string;
  name: string;
  area: string;
  inventory: Inventory;
  blanketAvailable?: number;
  jacketAvailable?: number;
  blanketReserved?: number;
  jacketReserved?: number;
  lat: number;
  lng: number;
  checkpoint: typeof CHECKPOINT_AT_POINT;
  checkpointLabel: typeof CHECKPOINT_AT_POINT_LABEL;
}

export interface ShelterNeed {
  needId: string;
  shelterId: string;
  name: string;
  area: string;
  itemType: ItemType;
  itemName: string;
  required: number;
  received: number;
  reserved: number;
  outstanding: number;
  urgent: boolean;
  lat: number;
  lng: number;
  uncoveredSince?: string;
  uncoveredHours?: number;
  color?: NeedColor;
  agedRedRecorded?: boolean;
}

export interface ActivityEntry {
  activityId: string;
  at: string;
  actorRole: "coordinator" | "shelter" | "volunteer" | "system";
  action:
    | "stock_added"
    | "need_posted"
    | "need_updated"
    | "urgent_set"
    | "seeded"
    | "claim_reserved"
    | "claim_picked_up"
    | "claim_in_transit"
    | "claim_arrived"
    | "claim_received"
    | "drop_code_failed"
    | "drop_code_reissued"
    | "claim_cancelled"
    | "claim_expired"
    | "claim_return_assigned"
    | "claim_returned"
    | "claim_released"
    | "need_aged_red";
  entityId: string;
  detail: string;
}

export function parsePositiveInteger(value: unknown, field: string): number {
  if (typeof value === "string" && value.trim() !== "" && /^-?\d+$/.test(value.trim())) {
    value = Number(value.trim());
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(`${field} must be a whole number of 1 or more.`);
  }
  if (value > 100000) {
    throw new ValidationError(`${field} is too large.`);
  }
  return value;
}

export function parseBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new ValidationError(`${field} must be true or false.`);
  }
  return value;
}

export function outstanding(required: number, received: number, reserved: number): number {
  return Math.max(0, required - received - reserved);
}

export function addStock(currentAvailable: number, qty: number): number {
  const amount = parsePositiveInteger(qty, "Quantity");
  if (!Number.isInteger(currentAvailable) || currentAvailable < 0) {
    throw new ValidationError("Available stock is invalid.");
  }
  return currentAvailable + amount;
}

export function presentNeed(
  need: Omit<ShelterNeed, "outstanding" | "itemName"> & { itemName?: string },
  now: Date | string | number = Date.now(),
): ShelterNeed {
  const remaining = outstanding(need.required, need.received, need.reserved);
  const view: ShelterNeed = {
    ...need,
    itemName: need.itemName || need.itemType,
    outstanding: remaining,
  };
  if (remaining <= 0) {
    delete view.uncoveredSince;
  }
  view.color = needColor(view, now);
  view.uncoveredHours = remaining > 0 ? uncoveredHours(view.uncoveredSince, now) : 0;
  return view;
}

export function sortNeeds<
  T extends {
    urgent: boolean;
    needId: string;
    name: string;
    outstanding?: number;
    color?: NeedColor;
    uncoveredSince?: string | null;
  },
>(needs: T[]): T[] {
  return [...needs].sort((a, b) =>
    compareNeedPriority(
      {
        color: a.color ?? (a.urgent ? "red" : "amber"),
        uncoveredSince: a.uncoveredSince,
        outstanding: a.outstanding ?? 0,
        needId: a.needId,
      },
      {
        color: b.color ?? (b.urgent ? "red" : "amber"),
        uncoveredSince: b.uncoveredSince,
        outstanding: b.outstanding ?? 0,
        needId: b.needId,
      },
    ),
  );
}

export function findDuplicateNeed(
  needs: Array<Pick<ShelterNeed, "needId" | "shelterId" | "itemType">>,
  shelterId: string,
  itemType: ItemType,
  exceptNeedId?: string,
): boolean {
  return needs.some(
    (need) =>
      need.shelterId === shelterId &&
      need.itemType === itemType &&
      need.needId !== exceptNeedId,
  );
}

export const SHELTERS = [
  {
    shelterId: "shelter-a",
    name: "Shelter A",
    area: "South Delhi",
    lat: 28.5494,
    lng: 77.2501,
  },
  {
    shelterId: "shelter-b",
    name: "Shelter B",
    area: "Nizamuddin",
    lat: 28.5892,
    lng: 77.2507,
  },
] as const;

function seedInventory(entries: Array<[string, string, number]>): Inventory {
  const inventory: Inventory = {};
  for (const [key, itemName, available] of entries) {
    inventory[key] = { itemName, available, reserved: 0, inTransit: 0 };
  }
  return inventory;
}

export const SEED_POINTS: CollectionPoint[] = [
  {
    pointId: "lajpat-nagar",
    name: "Lajpat Nagar",
    area: "Lajpat Nagar",
    inventory: seedInventory([
      ["blanket", "blanket", 20],
      ["jacket", "jacket", 6],
      ["rice", "rice", 15],
      ["soap bars", "soap bars", 10],
    ]),
    lat: 28.5677,
    lng: 77.2433,
    checkpoint: CHECKPOINT_AT_POINT,
    checkpointLabel: CHECKPOINT_AT_POINT_LABEL,
  },
  {
    pointId: "karol-bagh",
    name: "Karol Bagh",
    area: "Karol Bagh",
    inventory: seedInventory([
      ["blanket", "blanket", 8],
      ["jacket", "jacket", 10],
      ["rice", "rice", 5],
      ["soap bars", "soap bars", 12],
    ]),
    lat: 28.6519,
    lng: 77.1909,
    checkpoint: CHECKPOINT_AT_POINT,
    checkpointLabel: CHECKPOINT_AT_POINT_LABEL,
  },
];

export const SEED_NEEDS: ShelterNeed[] = [
  presentNeed({
    needId: "need-shelter-a-blanket",
    shelterId: "shelter-a",
    name: "Shelter A",
    area: "South Delhi",
    itemType: "blanket",
    itemName: "blanket",
    required: 12,
    received: 0,
    reserved: 0,
    urgent: true,
    lat: 28.5494,
    lng: 77.2501,
  }),
  presentNeed({
    needId: "need-shelter-a-rice",
    shelterId: "shelter-a",
    name: "Shelter A",
    area: "South Delhi",
    itemType: "rice",
    itemName: "rice",
    required: 10,
    received: 0,
    reserved: 0,
    urgent: false,
    lat: 28.5494,
    lng: 77.2501,
  }),
  presentNeed({
    needId: "need-shelter-b-jacket",
    shelterId: "shelter-b",
    name: "Shelter B",
    area: "Nizamuddin",
    itemType: "jacket",
    itemName: "jacket",
    required: 8,
    received: 0,
    reserved: 0,
    urgent: false,
    lat: 28.5892,
    lng: 77.2507,
  }),
  presentNeed({
    needId: "need-shelter-b-soap bars",
    shelterId: "shelter-b",
    name: "Shelter B",
    area: "Nizamuddin",
    itemType: "soap bars",
    itemName: "soap bars",
    required: 6,
    received: 0,
    reserved: 0,
    urgent: false,
    lat: 28.5892,
    lng: 77.2507,
  }),
];

export { inventoryFromPoint };
