# StoryMaze — Stock

Bookmarks, bags, stationery, merchandise and the branch's own supplies: the organization's **items**, their **stock at
each branch**, and every **move** of it — received (from a purchase order or not), sent to another branch, used at
the branch, sold in the members' shop (docs/SHOP.md), written off with a reason, and corrected by a **count**. Stock
never goes below zero, nor below what shop orders hold (being paid for, or paid and not handed over), without a
reason (D78). Each branch is told once when an
item falls to its **low level**.

- Server: `functions/src/stock/` — `model.ts` (items, balances, moves, limits), `ledger.ts` (every change to a
  branch's stock, its rules and its move), `items.ts` (items, levels, moves, low levels), `moves.ts` (receive, use,
  write off, transfers, counts), `job.ts` (low-stock notices), `index.ts`. The transfer machine is
  `functions/src/machines/stock.ts`.
- Web: `apps/web/src/admin/stock/StockPage.tsx`, `apps/web/src/data/stock.ts`.
- Help: the "Stock" guide (`apps/web/src/help/guides/stock.ts`).

## 1. The module and who uses it

The module is `stock` (Off on live until switched on). The shop needs it: its items and stock are these.

| Permission       | Who                                                      | What                                                                      |
| ---------------- | -------------------------------------------------------- | ------------------------------------------------------------------------- |
| `stock.view`     | Branch Owner, Senior Librarian, Librarian, Finance Admin | See a branch's stock, moves, transfers and counts                         |
| `stock.manage`   | Branch Owner, Senior Librarian, Librarian                | Receive, use, send and receive transfers, count, set a branch's low level |
| `stock.writeOff` | Branch Owner, Senior Librarian                           | Write off with a reason; take stock below zero with a reason              |
| `stock.items`    | Branch Owner, Finance Admin (every branch)               | Keep the organization's list of items                                     |

## 2. Items and the ledger

An item has a SKU (2–24 capitals, digits or dashes, unique in the organization through `stockSkus/{sku}`), a name, a
kind, what it is counted in, a price in paise including GST, a GST rate (from the organisation's list under Settings → Master Control → GST rates, D95; an item keeps a
rate taken off the list later) and HSN code (for tax invoices,
docs/INVOICES.md), whether it is for sale, and a low level. Archived items take no new moves.

Each item's stock at a branch is a balance (`stock/{branchId}_{itemId}`): **on hand** and **held** (shop
orders being paid for, for up to 20 minutes while the member pays (D79), and paid orders not yet handed over). Free stock is on hand less held. Every change goes through `BranchStock` in `ledger.ts`,
which reads the balances first, applies the changes, and writes each balance with a move recording what was there
after. A change that would leave on hand below zero, or below what is held, is refused (`STOCK_SHORT`, in plain words
naming the item) unless it carries a `shortReason`, which only those with `stock.writeOff` may give; the move keeps
it.

## 3. Moves

- **Received** at a branch, with a purchase order's reference when purchasing is on: an approved, sent or partly
  received order of the branch (purchasing's own receiving statuses); one received in full or closed is refused.
- **Used** at the branch (`stock.manage`) or **written off** with a reason (`stock.writeOff`).
- **Transfers**: sending takes the items out at once (`TRANSFER_OUT`); the other branch marks it received
  (`TRANSFER_IN`), or the sender cancels it on the way and the items come back (`TRANSFER_BACK`). A transfer is
  `SENT`, `RECEIVED` or `CANCELLED` and moves once: two people receiving at once, one is refused (`TRANSFER_NOT_SENT`).
- **Counts**: the counted numbers for some items; each difference from on hand is a `COUNT` move, and the count is
  kept with what was expected and found. A difference needs a reason. A count below what shop orders hold is refused
  (`STOCK_COUNT_BELOW_HELD`): wait a few minutes for payments under way to finish (an unpaid hold lapses by itself),
  or hand over or cancel the paid orders, then count again.
- **Sold**: from the shop, when an order is handed over (docs/SHOP.md).

## 4. Low stock

A balance is marked low when its free stock falls to the branch's level for the item (or the item's), once each time
it does. The stock job (every hour) sends one notice (`stock.low`, linking to `/ops/stock?branch=…`) to those with
`stock.manage` at the branch, and clears the mark when the stock is back above the level.

## 5. Data and actions

| Collection                               | What                                                                                           |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `orgs/{orgId}/stockItems/{itemId}`       | sku, name, category, unit, priceMinor, gstRateBps, hsn, forSale, lowLevel, description, status |
| `orgs/{orgId}/stockSkus/{sku}`           | itemId (uniqueness)                                                                            |
| `orgs/{orgId}/stock/{branchId}_{itemId}` | onHand, held, lowLevel (branch's own), low, lowSince, alertDue                                 |
| `orgs/{orgId}/stockMoves/{moveId}`       | branchId, itemId, kind, qty, onHandAfter, note, shortReason, ref, by, at                       |
| `orgs/{orgId}/stockTransfers/{id}`       | fromBranchId, toBranchId, status, lines, note, sentAt, receivedAt, cancelReason                |
| `orgs/{orgId}/stockCounts/{id}`          | branchId, lines (expected, counted, difference), reason, differences, by, at                   |

Actions: `stock-items`, `stock-saveItem`, `stock-levels`, `stock-setLevel`, `stock-moves`, `stock-low`,
`stock-receive`, `stock-adjust`, `stock-transfer`, `stock-receiveTransfer`, `stock-cancelTransfer`, `stock-transfers`,
`stock-count`, `stock-counts`. Audit: `stock.*` (read with `stock.view`), `stock.item` (organization-wide).
