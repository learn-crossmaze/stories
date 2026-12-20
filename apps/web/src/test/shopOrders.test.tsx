import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ShopOrder } from "../data/shop";
import { sh } from "../strings/shop";

// Members → Shop orders (docs/SHOP.md): what each role may do with a branch's orders, with the server faked where the
// app calls it: `world.respond` answers each action, `world.calls` is what was sent.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  orders: [] as unknown[],
  /** A Librarian at Central (sells, gets orders ready, hands them over). */
  claims: {
    v: 1,
    sa: false,
    o: { corp: { r: ["LIB"], b: ["cen"] } },
  } as unknown,
}));
const calls = world.calls as Sent[];
const sent = (action: string) => calls.filter((c) => c.action === action);

vi.mock("firebase/functions", () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    if (data.action === "shop-orders")
      return { data: { orders: world.orders } };
    if (data.action === "shop-cancel")
      return {
        data: {
          shopOrderId: data.shopOrderId,
          status: "CANCELLED",
          refundDue: true,
        },
      };
    return { data: { shopOrderId: data.shopOrderId } };
  },
}));
vi.mock("../data/services", () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ claims: world.claims, user: { uid: "me" } }),
}));
vi.mock("../admin/Workspace", () => ({
  useWorkspace: () => ({
    org: { id: "corp", name: "Stories" },
    branch: { id: "cen", name: "Central" },
    branches: [{ id: "cen", name: "Central", status: "ACTIVE" }],
    myBranches: [{ id: "cen", name: "Central" }],
    branchesLoading: false,
    setBranchId: () => {},
    branchName: () => "Central",
    moduleState: () => "ON",
  }),
}));

const { ShopPage } = await import("../admin/shop/ShopPage");

const order = (over: Partial<ShopOrder>): ShopOrder => ({
  id: "o1",
  number: "CEN-SO2627-00001",
  branchId: "cen",
  memberId: "m1",
  memberCode: "CEN-M000001",
  memberName: "Asha Rao",
  channel: "ONLINE",
  fulfilment: "COLLECT",
  lines: [
    {
      itemId: "i1",
      sku: "BM-01",
      name: "Bookmark set",
      unit: "set",
      qty: 2,
      unitPriceMinor: 5000,
      gstRateBps: 1200,
      hsn: "4911",
      amountMinor: 10000,
    },
  ],
  totalMinor: 10000,
  status: "PAID",
  held: true,
  holdUntil: null,
  payUrl: null,
  paymentId: "p1",
  deliveryId: null,
  refund: null,
  cancelReason: null,
  placedAt: "2026-12-18T05:00:00Z",
  paidAt: "2026-12-18T05:01:00Z",
  readyAt: null,
  handedOverAt: null,
  cancelledAt: null,
  ...over,
});
const rowOf = async (number: string) =>
  (await screen.findByText(number)).closest("tr") as HTMLElement;

beforeEach(() => {
  calls.length = 0;
  world.claims = { v: 1, sa: false, o: { corp: { r: ["LIB"], b: ["cen"] } } };
  world.orders = [];
});

describe("shop orders", () => {
  it("a librarian sells, gets a paid order ready and hands it over, but cannot cancel a paid one", async () => {
    world.orders = [order({})];
    render(
      <MemoryRouter>
        <ShopPage />
      </MemoryRouter>,
    );
    expect(
      screen.getByRole("heading", { level: 1, name: sh.nav }),
    ).toBeTruthy();
    const row = await rowOf("CEN-SO2627-00001");
    expect(screen.getByRole("button", { name: sh.sell })).toBeTruthy();
    expect(within(row).getByRole("button", { name: sh.handOver })).toBeTruthy();
    expect(within(row).queryByRole("button", { name: sh.cancel })).toBeNull();
    await userEvent.click(within(row).getByRole("button", { name: sh.ready }));
    expect(await screen.findByText(sh.readyDone)).toBeTruthy();
    expect(sent("shop-ready")).toEqual([
      expect.objectContaining({
        orgId: "corp",
        shopOrderId: "o1",
        requestId: expect.any(String),
      }),
    ]);
  });

  it("finance cancels a paid order for a refund and marks it refunded, but does not sell or hand over", async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ["FIN"], b: ["cen"] } } };
    world.orders = [
      order({}),
      order({
        id: "o2",
        number: "CEN-SO2627-00002",
        status: "CANCELLED",
        refund: "DUE",
        cancelReason: "Changed their mind",
      }),
    ];
    render(
      <MemoryRouter>
        <ShopPage />
      </MemoryRouter>,
    );
    const paid = await rowOf("CEN-SO2627-00001");
    expect(screen.queryByRole("button", { name: sh.sell })).toBeNull();
    expect(within(paid).queryByRole("button", { name: sh.ready })).toBeNull();
    expect(
      within(paid).queryByRole("button", { name: sh.handOver }),
    ).toBeNull();
    expect(within(paid).getByRole("button", { name: sh.cancel })).toBeTruthy();
    const cancelled = await rowOf("CEN-SO2627-00002");
    expect(within(cancelled).getByText(sh.refundDue)).toBeTruthy();
    await userEvent.click(
      within(cancelled).getByRole("button", { name: sh.markRefunded }),
    );
    expect(await screen.findByText(sh.markRefundedDone)).toBeTruthy();
    expect(sent("shop-markRefunded")).toEqual([
      expect.objectContaining({ shopOrderId: "o2" }),
    ]);
  });

  it("says plainly when the branch has no orders", async () => {
    render(
      <MemoryRouter>
        <ShopPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(sh.none)).toBeTruthy();
  });
});
