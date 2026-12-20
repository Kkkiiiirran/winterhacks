import { ValidationError } from "./errors";

export type ItemType = string;

export interface InventoryEntry {
  itemName: string;
  available: number;
  reserved: number;
  inTransit: number;
}

export type Inventory = Record<string, InventoryEntry>;

export function normalizeItemName(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export function parseItemType(value: unknown): ItemType {
  if (typeof value !== "string") {
    throw new ValidationError("Item name is required.");
  }
  const display = value.trim().replace(/\s+/g, " ");
  if (display === "") {
    throw new ValidationError("Item name is required.");
  }
  if (display.length > 60) {
    throw new ValidationError("Item name must be 60 characters or fewer.");
  }
  return normalizeItemName(display);
}

export function displayItemName(value: unknown): string {
  if (typeof value !== "string") {
    throw new ValidationError("Item name is required.");
  }
  const display = value.trim().replace(/\s+/g, " ");
  parseItemType(display);
  return display;
}

export function isItemType(value: unknown): value is ItemType {
  return typeof value === "string" && normalizeItemName(value) !== "" && normalizeItemName(value).length <= 60;
}

export function itemDisplayName(itemType: string, itemName?: string): string {
  if (itemName && itemName.trim()) return itemName.trim().replace(/\s+/g, " ");
  return itemType;
}

export function formatItemQuantity(itemType: string, qty: number, itemName?: string): string {
  const key = normalizeItemName(itemType);
  if (key === "rice") {
    return `${qty} kg of rice`;
  }
  const name = itemDisplayName(itemType, itemName).toLowerCase();
  if (qty === 1 || name.endsWith("s")) {
    return `${qty} ${name}`;
  }
  return `${qty} ${name}s`;
}

export function capitalize(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function emptyEntry(itemName: string): InventoryEntry {
  return { itemName, available: 0, reserved: 0, inTransit: 0 };
}

export interface LegacyPointStock {
  inventory?: Inventory;
  blanketAvailable?: number;
  jacketAvailable?: number;
  blanketReserved?: number;
  jacketReserved?: number;
  blanketInTransit?: number;
  jacketInTransit?: number;
}

export function inventoryFromPoint(item: LegacyPointStock): Inventory {
  const inventory: Inventory = {};
  if (item.inventory && typeof item.inventory === "object") {
    for (const [key, entry] of Object.entries(item.inventory)) {
      const normalized = normalizeItemName(key);
      if (!normalized || !entry) continue;
      inventory[normalized] = {
        itemName: entry.itemName || key,
        available: Number(entry.available ?? 0),
        reserved: Number(entry.reserved ?? 0),
        inTransit: Number(entry.inTransit ?? 0),
      };
    }
    return inventory;
  }

  if (item.blanketAvailable !== undefined || item.blanketReserved !== undefined) {
    inventory.blanket = {
      itemName: "blanket",
      available: Number(item.blanketAvailable ?? 0),
      reserved: Number(item.blanketReserved ?? 0),
      inTransit: Number(item.blanketInTransit ?? 0),
    };
  }
  if (item.jacketAvailable !== undefined || item.jacketReserved !== undefined) {
    inventory.jacket = {
      itemName: "jacket",
      available: Number(item.jacketAvailable ?? 0),
      reserved: Number(item.jacketReserved ?? 0),
      inTransit: Number(item.jacketInTransit ?? 0),
    };
  }
  return inventory;
}

export function inventoryList(inventory: Inventory): Array<InventoryEntry & { itemType: string }> {
  return Object.entries(inventory)
    .map(([itemType, entry]) => ({ ...entry, itemType }))
    .sort((a, b) => a.itemName.localeCompare(b.itemName));
}

export function availableQuantity(inventory: Inventory, itemType: string): number {
  return Number(inventory[normalizeItemName(itemType)]?.available ?? 0);
}

export function needIdFor(shelterId: string, itemType: string): string {
  const key = normalizeItemName(itemType);
  if (/^[a-z0-9-]+$/.test(key)) return `need-${shelterId}-${key}`;
  return `need-${shelterId}-${encodeURIComponent(key)}`;
}
