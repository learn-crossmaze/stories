# StoryMaze — Home delivery

Branches take books to members' homes and collect them back. A visit goes out in one of three ways:

| Way                      | What happens                                                                                                                                                     | Set up                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **Own staff**            | A staff member with the _Delivery person_ role (or a librarian or manager) rides out. They report the visit in **My employment → My deliveries** on their phone. | Grant the _Delivery person_ role at the branch (Roles & access). |
| **Other courier**        | Any courier or local runner. Staff enter its name, reference/AWB and an optional tracking link, then report the outcome by hand.                                 | Nothing.                                                         |
| **Courier app (Porter)** | StoryMaze books a rider through the courier's API, follows the order and closes the visit when the courier drops the books.                                      | An API key from the courier (§4).                                |

Code: `functions/src/delivery` (orders, settings, couriers, webhook, member actions) and
`apps/web/src/admin/circulation/Deliveries.tsx`, `admin/organization/DeliverySettings.tsx`, `member/HomeDelivery.tsx`.
Google Maps (address search, checked locations, the fee by distance and the run in route order, §8) is in
`functions/src/core/maps.ts` and `delivery/maps.ts`; the handover code (§9) in `delivery/handover.ts`.

## 1. Branch settings (Settings → Member settings → Delivery)

Who: `delivery.configure` (head office, franchise owner, branch manager). Stored on the branch (`delivery`); the
courier API keys and the webhook token are in `branches/{b}/private/delivery`, which no client can read, sealed
with the sealing key (`functions/src/core/secrets.ts`, docs/DEPLOYMENT.md §0); ones saved before sealing are read as
they are and sealed on the next save. If a saved key or the webhook token can no longer be read (sealed with another
key, or copied from elsewhere), the page says so (`secretsUnreadable`) instead of failing; saving then asks again for
the key of each courier that is switched on, drops the unreadable key of one that is off, and makes a new webhook URL
to give the courier. Bookings and status updates fail until then.

- **Offer home delivery**: switches the service on for the branch (the member app shows _Home delivery_ on My Books).
- **Fee per visit**: in rupees, 0 = free. The fee is recorded on each visit as _due_ and collected at the door (cash,
  UPI or card, by the rider) or later at the counter (_Record fee_). It can be waived when dispatching or afterwards.
  A collected fee is a payment with purpose `DELIVERY_FEE`, so it appears in Payments & refunds, with its receipt
  and, where the branch issues GST invoices, a tax invoice (the fee includes GST; docs/INVOICES.md). Where the Cash book
  module is On at the branch (docs/CASHBOOK.md §2), one paid in cash at the counter is entered in its drawer at once;
  one paid in cash at the door is **with the rider** (`feeCash`) until it is handed in at the counter, and only then
  entered (`deliveries-handInFees`).
- **PIN codes**: the PIN codes the branch delivers to. Empty = any.
- **Time slots**: e.g. `10:00–13:00`, one per line. Empty = no slots (the branch calls to fix a time).
- **Branch map location**: paste a Google Maps link or `lat, lng`, or use the device's location. Courier apps need it
  as the pickup point.
- **Ways to deliver**: own staff, other couriers, and each courier app (with its API key and _Live_/_Test_ account).
- **Fee by road distance** (Delivery maps, §8): up to 10 bands, each "up to N km by road: this fee". The first band a visit's
  road distance from the branch falls in sets its fee; further than every band, the last one. Needs the branch map
  location. Used only where Maps is on at the branch and the address has a location; otherwise the flat fee above, and
  the visit says why (`fee.basis`).
- **Handover code** (§9): riders ask the member for a 4-digit code at the door before a visit by the branch's own staff
  counts as delivered.

## 2. Booking a visit

A visit is a **Delivery** (books to the member), a **Pickup** (books back) or an **Exchange** (both in one visit).

- **At the branch**: Operations → Circulation → **Deliveries** → _New delivery_: find the member, choose the type,
  date, time slot, the ready reservations to bring, the borrowed books to collect, the address (with an optional map
  pin) and a note ("any two adventure books").
- **In the member app** (My Books → _Home delivery_): the member (or a guardian for a child) books from their home
  branch. Members may book only when their **plan includes home delivery** (Plans → _home delivery_): a delivery or
  exchange needs an active plan with delivery; a pickup needs the current or latest plan to include it. Staff may
  book for anyone.

Rules (both): the branch delivers (switched on, PIN code accepted), the date is today to 14 days ahead, the slot is one
of the branch's, the reservations are the member's and ready at this branch, the books to collect are on loan to the
member, and the member has **no other visit open**. Members may cancel until it is dispatched. Nothing moves until
dispatch; the member gets the _Home delivery booked_ WhatsApp message.

The form does part of the work (the server rules above still decide):

- **Address remembered**: a booking saves its address (landmark and map pin included) on the member as
  `deliveryAddress`, in the same transaction. The next booking, at the branch or in the app, starts from it, else from
  the profile address. It is a prefill only, never treated as checked, and `members-update` removes it when the
  profile address changes (the member moved).
- **Told early**: at the branch, a member who already has a visit on the board is shown that visit instead of the
  form. A PIN code outside the branch's list is flagged under the field as soon as it is complete; it does not stop
  the booking, because the list on screen can be out of date.
- **Pickup**: the books out start ticked (ten at most, what one visit can collect). An exchange starts unticked:
  changing a pickup to an exchange takes the form's own ticks back and keeps only ticks the person made.

## 3. Dispatch, the visit, and returns

```
REQUESTED ──dispatch──▶ OUT ──visit reported──▶ RETURNING ──branch receives──▶ COMPLETED / FAILED
    │                    │                        (only when books come back)
    └──cancel──▶ CANCELLED └──▶ COMPLETED (nothing to bring back) / FAILED (nothing was sent)
```

The declared machines, with who may make each move, are in [STATE_MACHINES.md](STATE_MACHINES.md#delivery-delivery)
(`functions/src/machines/delivery.ts`): a delivery's status, and a courier order's (`provider.status`). Any other
move is refused with `INVALID_TRANSITION` before anything is written.

- **Dispatch** (`delivery.assign`: librarian, manager, owner): scan the books going out (ready reservations are filled
  in), choose the way (own staff → who; other courier → name, reference, tracking link; courier app → _Get fare_ shows
  Porter's quote), optionally waive the fee. In one transaction the books are **issued to the member** with the
  desk's own rules (active plan, plan limit, a reserved copy only to its member; the loans carry `channel: DELIVERY`
  and the `deliveryId`). For an exchange, the books being collected count as already returned for the plan limit.
  The member gets _Books on the way_ (or _Pickup on the way_) with who is coming.
  The dialog opens at once from the board's row: the ready reservations are read behind it (`deliveries-get`) and
  added to whatever was scanned meanwhile, and _Dispatch_ waits for that read so that no ready book is left behind.
  A pickup sends no books and reads nothing. The method, rider and courier name of the branch's last dispatch are
  the starting choices (kept in the browser, per branch); a courier app is never a remembered default, and a rider
  who no longer works at the branch falls back to the first on the list.
- **Several visits with one rider**: on _To dispatch_, staff with `delivery.assign` tick pickups and visits whose
  books were all reserved, choose the rider and press _Send N with …_; one confirmation names the rider and the
  members (a visit can't be moved to another rider afterwards). Each visit is still its own `deliveries-dispatch`
  (own transaction, audit entry and WhatsApp message), three at a time. For a visit that sends books, the member's
  ready reservations are read just before: they must be exactly the ones the visit was booked with, each with its
  copy set aside; otherwise the visit is left out with a note on its card to open _Dispatch_. A refused visit never
  holds up the others, and the board is read again once at the end. A request by note, another courier, a courier
  app, a fee waiver or extra books need the single dialog.
- **The visit**: the rider (only the one assigned, while they still hold `delivery.execute` or `delivery.manage` at
  the delivery's branch, or anyone with `delivery.manage` there) reports **Delivered** — who
  received it, which borrowed books they collected, and the fee if collected — or **Couldn't deliver** with the
  reason. The member gets _Delivery completed_ or _Delivery not completed_.
- **Back at the branch**: when books come back (collected ones, or books that could not be delivered), the visit
  waits in _Coming back_. **Receive books** returns them through the desk's return code: loans close, copies go to
  inspection, the member's count drops. Books from a failed delivery are marked `returnReason: DELIVERY_FAILED`.
  A reservation filled by a failed delivery is not restored: the member reserves again.
  When one rider or courier has two or more bags waiting, **Receive all N bags** lists each bag with its books,
  ticked; staff untick a bag that is not back. Each ticked bag is its own `deliveries-receive` (three at a time). A
  bag that fails stays in the dialog with the reason, to be tried again; one that someone else received meanwhile
  counts as done.
- **Cancel**: before dispatch the visit just closes. Once out, the books sent come back to be received, and a booked
  courier is cancelled through its API (if that fails, the board says to cancel it in the courier's app too). A fee
  still due is waived (`fee: FREE, method: WAIVED`): the visit didn't happen.
- **Fee later** (`deliveries-recordFee`, `delivery.manage`): a fee not collected at the door can be recorded at the
  counter only for a visit that happened (COMPLETED, or RETURNING after a delivered visit); a failed or cancelled
  visit can't be charged (`NOT_DELIVERED`). Waiving is always possible. The fee payment is written by one helper
  (`delivery/fees.ts`) whether it is taken at the door or at the counter.
- **Cash from the door** (where the Cash book module is On at the branch): a fee the rider took in cash is recorded as
  paid and kept on the visit as `feeCash` _with the rider_ (who took it: the rider, or the courier or person who
  reported it), so the drawer's count doesn't expect it yet; the board shows _Cash with {name}_ on the visit. The
  Cash book's Day tab lists what each rider holds (`deliveries-feesWithRiders`, `cash.view`), and when the rider
  brings it in, staff with `cash.manage` at the branch tick what was handed in (`deliveries-handInFees`, audited
  `cash.deliveryFees`): each fee enters the drawer as _Payment received_ with the payment's id, and `feeCash` becomes
  `HANDED_IN` with its entry, who received it and when. A fee not with the rider is refused (`NOT_WITH_RIDER`).

The Operations dashboard and the menu show how many visits wait to be dispatched and how many bags wait to be
received; `deliveries-counts` gives those two numbers from two count queries, without reading the visits. The board
reads the open visits
(`deliveries-list`) and reads what closed in the last 14 days only while the _Done_ tab is showing, afresh each
time it is opened. It opens on _To dispatch_, or on _Coming back_ when nothing waits to go out; `?tab=RETURNING`
(or any other tab's name) in the address opens that tab. From the report of a plain delivery nothing is read; for
a pickup or exchange the form opens at once and the member's books arrive behind it (_Delivered_ can be saved
once they have).

## 4. Courier apps (Porter)

Porter's business API books two-wheelers within its cities. Ask Porter for API access on
[porter.in/api-integrations](https://porter.in/api-integrations); they send an API key and the API contract.

1. Settings → Member settings → Delivery: set the **branch map location**, tick **Book Porter from the dispatch screen**, paste
   the **API key**, choose **Live** (or **Test** for Porter's UAT environment), Save.
2. Open **Status updates (webhook)** and send the URL to Porter's API team so rider updates reach StoryMaze instantly.
   Without it, StoryMaze asks Porter when the Deliveries board is opened (at most once a minute per order, Porter's limit)
   and when staff press _Refresh status_. The board asks only when it shows a courier order that is out; up to ten
   orders are asked about together, each updated on its own, so one slow order does not hold up the rest.
3. Members' addresses need a **map pin** (they can use _Use my current location_ in the app; staff can paste a Google
   Maps link).

How it works (`functions/src/delivery/couriers.ts` talks to Porter; `courierBooking.ts` books, tracks and cancels
for a delivery):

| Call   | Porter API v1 (`x-api-key` header)                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fare   | `GET /v1/get_quote` with pickup and drop coordinates and the customer's mobile; StoryMaze shows each vehicle's fare and pickup time                                                                                                                                                                                                                                                                                                           |
| Book   | `POST /v1/orders/create` with `request_id` = the delivery id, pickup and drop addresses with coordinates and contacts, and instructions. The request id is the idempotency key: a retry after no answer or a server error **reuses it** (Porter may have booked the first time); only after Porter refused the booking (4xx) or cancelled the order does the next booking use `<id>-2`, `-3`… (`provider.requestNo`, `provider.requestSpent`) |
| Track  | `GET /v1/orders/{order_id}`: status, rider (name, phone, vehicle), fare                                                                                                                                                                                                                                                                                                                                                                       |
| Cancel | `POST /v1/orders/{order_id}/cancel`                                                                                                                                                                                                                                                                                                                                                                                                           |

Hosts: `https://pfe-apigw.porter.in` (Live), `https://pfe-apigw-uat.porter.in` (Test). Porter's states map to StoryMaze's
as _Finding a rider_ (open), _Rider on the way_ (accepted), _Picked up_ (live), _Dropped_ (ended) and _Cancelled by
courier_. When Porter drops a **delivery**, the visit completes; when it drops a **pickup** at the branch, the bag
waits in _Coming back_ to be received. Porter carries one way, so an exchange goes with own staff, or as a delivery
and a pickup. Porter does not take cash on delivery; its fare is charged to your Porter account and is separate
from the member's delivery fee.

- **Booking happens after the dispatch commits**: if Porter refuses (e.g. location not serviceable), the books are
  already out and the board shows _Booking failed_ with Porter's reason and **Book again** (or cancel the visit).
  Courier errors are shown in plain words.
- **Webhook**: `…/deliveryWebhook?o=<orgId>&b=<branchId>&t=<token>`. The token proves the call is for the branch.
  The body only tells StoryMaze which order changed (`order_id`); StoryMaze then asks Porter for the order itself, and
  falls back to the event's status if Porter cannot answer.
- **Forward only**: webhooks can arrive late or out of order, so a courier's report makes only the moves declared for
  reports (`courierReportMoves`, apart from the booking moves StoryMaze and staff make). A report of an earlier step
  (e.g. _Rider on the way_ after _Picked up_, or anything after _Dropped_) is skipped and logged, never written back,
  and a report never moves a cancelled order: a late _created_ can't book it again under the old order number, which
  would stop staff from booking it afresh. The one step back is Porter saying it **reopened** an order whose rider
  dropped out before pickup (`order_reopened`, _Rider on the way_ → _Finding a rider_); a plain _open_ or _created_
  after a rider accepted is taken as late and skipped, so the rider shown stays until the next rider accepts. If
  staff cancel a visit just as Porter reports the order dropped, the drop stands.
- **Saving a booking**: the courier's answer is saved in a transaction against the order's status as stored then. If
  two tries run at once (the dispatch's own step and **Book again**), the booking saved first stands, and a try that
  failed meanwhile never marks the booked order failed.
- **Confirm with your credentials**: Porter shares its full API contract with business accounts only. The calls above
  follow that contract; if Porter's team gives you a different path or field, change it in one place
  (`couriers.ts`).

### Adding another courier (Borzo, Shadowfax, Uber Direct…)

Each courier is one adapter with four calls — `quote`, `book`, `track`, `cancel` — in `couriers.ts`, plus its entry in
`COURIERS` and a status map. The settings page, dispatch screen, webhook and board pick it up automatically.

## 5. Permissions

The ready-made roles that hold each one (every role: [RBAC_TABLE.md](RBAC_TABLE.md)):

| Permission           | Roles          | Allows                                                                                                                                                                                                                      |
| -------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `delivery.configure` | OWN, SLIB      | Settings → Delivery, courier keys, webhook URL                                                                                                                                                                              |
| `delivery.manage`    | OWN, SLIB, LIB | The board, booking visits, reporting for a rider, receiving, cancelling, fees                                                                                                                                               |
| `delivery.assign`    | OWN, SLIB, LIB | Dispatching, fares, booking the courier                                                                                                                                                                                     |
| `delivery.execute`   | DEL            | My deliveries: seeing and reporting the visits assigned to them, at the branches where they hold it (a rider whose role or branch is taken away no longer sees their run, `deliveries-mine`, nor a visit, `deliveries-get`) |

Address search (§8) needs `delivery.manage` at the branch; the run in route order (`deliveries-planRun`) is the caller's
own and needs `delivery.execute` or `delivery.manage`. A handover code (§9) is entered by the visit's rider or someone
with `delivery.manage` at its branch; confirming a handover without it needs `delivery.manage`. The Maps key (§8) is a
Super Admin's.

Members book and cancel their own visits (`me-requestDelivery`, `me-cancelDelivery`), search addresses
(`me-searchAddress`, `me-placeAddress`) and see their handover code (`me-handoverCode`), checked by ownership like other
`me-*` actions. Deliveries are read only through functions (Security Rules deny clients).

## 6. Data

`orgs/{o}/deliveries/{id}`: `branchId`, member (`memberId`, `memberCode`, `memberName`, `phone` — the guardian's for a
child), `kind`, `status`, `address` (lines, landmark, city, state, PIN, `geo`, `placeId`, `checked`: whether the server
checked the location with Google, §8), `date`, `slot`, `note`, `holdIds` +
`holdTitles`, `collectLoanIds` + `collectTitles`, `sent[]` and `collected[]` (`loanId`, `copyId`, `copyCode`,
`bookTitle`), `fee` (`amountMinor`, `status` FREE/DUE/PAID, `paymentId`, `method`, `basis`: `DISTANCE` with `km` and `upToKm`, or
`FLAT` with `why` NO_BANDS/MAPS_OFF/NO_LOCATION/UNCHECKED/MAPS_FAILED), `handover` (§9: `status`, `nonce`, `hash`, `tries`,
`verifiedAt`/`verifiedBy` or `confirmedBy`), `feeCash` (a fee paid in cash
at the door where the branch keeps a cash book: `status` WITH_RIDER/HANDED_IN, `amountMinor`, `paymentId`, `with`
{uid, name}, then `entryId`, `receivedBy`, `receivedAt`), `method` (OWN, MANUAL, PORTER),
`rider`, `courier`, `provider` (`key`, `orderId`, `status`, `raw`, `trackingUrl`, `fareMinor`, `partner`, `error`,
`attempts`, `requestNo`, `requestSpent`, `syncedAt`), `outcome`, `failReason`, `handedTo`, `requestedBy`, `shopOrders`
(§10: `orderId`, `number`, `items`, `outcome` null/DELIVERED/NOT_DELIVERED) and timestamps (`requestedAt`,
`dispatchedAt`, `reportedAt`, `receivedAt`, `cancelledAt`, `closedAt`). Indexes: member + status, member +
requestedAt, branch + status + requestedAt, branch + closedAt, rider + status.

The member document carries `deliveryAddress` (the address of the member's last booking, §2).

Callables: `deliveries-*` on the `circulation` router (settings, saveSettings, create, list, counts, get, mine, dispatch,
quote, book, sync, report, receive, cancel, recordFee, feesWithRiders, handInFees, searchAddress, placeAddress, planRun,
checkCode, confirmHandover); `me-requestDelivery`, `me-cancelDelivery`, `me-searchAddress`, `me-placeAddress` and
`me-handoverCode` on the `members` router; `platform-mapsSettings`, `platform-saveMapsSettings` and `platform-testMaps`
on the `platform` router. `platform/maps` holds the Maps key, sealed.
Code (`functions/src/delivery/`): `orders.ts` (request, dispatch, report, receive, cancel), `shopOrders.ts` (shop
orders on a visit, §10), `courierBooking.ts`
(book, quote, track, sync, cancel at the courier), `fees.ts` (the fee), `orderQueries.ts` (board, counts, rider's run, one
delivery), `messages.ts` (what the member is told), `model.ts` (types, settings and shared helpers), `couriers.ts`
(courier adapters), `member.ts` (member app), `webhook.ts`.
HTTP: `deliveryWebhook`. WhatsApp events (docs/WHATSAPP.md): _Home delivery booked_, _Books on the way_, _Pickup on
the way_, _Delivery completed_, _Delivery not completed_.

## 7. Deploying

The backend deploy (`npm run publish:all`, docs/DEPLOYMENT.md §2) deploys the new `deliveryWebhook` function, the delivery actions and the Firestore indexes
(they build in a few minutes). Then set up each branch (§1) and mark the plans that include home delivery.

## 8. Google Maps (Delivery maps)

Off until a Super Admin saves a Google Maps API key in **Settings → Platform → Maps** and switches it on, and then only at
the branches where the organization switches on the **Delivery maps** module (Master control → Modules; it is Off on
the live project until then, D72). One key serves every organization. It is sealed with the sealing key
(`core/secrets.ts`, D23) in `platform/maps` and never sent to a browser: every call to Google goes through the server
(`core/maps.ts`), outside any transaction (D24), with an hourly limit per person (docs/API.md). **Try the key** on the
page looks an address up, so a Super Admin learns at once whether the key works.

What it does, and what happens without it (Maps off, or Google failing or refusing):

| Where                                                      | With Maps                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Without                                                                                                                                                                                |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Booking forms (staff and member app)                       | **Find the address**: suggestions as you type (Places Autocomplete, in India, near the branch); choosing one fills the address and its location (Place Details). One search session per address, so Google bills one session.                                                                                                                                                                                                                                                                                                                                                                                     | Type the address; paste a map link or use the device's location for the pin.                                                                                                           |
| The booking's location (`prepare`, before the transaction) | A chosen place, sent with its lines as Google gave them, takes its location from Google, never from the browser. Any other address is looked up as typed (Geocoding), even with a pin: a pin within 300 m of Google's location for the lines is kept (it is often the exact gate), one further away is replaced by Google's. A place sent with other lines is looked up by its lines, not trusted. A location found only for the area or city, or a partial match, is not used. The member's saved address, already checked and sent back unchanged, is not looked up again. The visit records `address.checked`. | The address as typed; a pin dropped by hand is kept for the rider, unchecked.                                                                                                          |
| Fee by road distance (§1)                                  | The road distance from the branch to the address's **checked** location (Routes API, two-wheeler, without traffic: the same answer at any hour) picks the band. A pin Google could not confirm never sets the fee: the browser would choose its own.                                                                                                                                                                                                                                                                                                                                                              | The branch's flat fee, with the reason on the visit (`MAPS_OFF`, `NO_LOCATION`, `UNCHECKED` for a pin Google could not confirm, `MAPS_FAILED`). A booking never fails because of Maps. |
| The rider's run (**Put in route order** on My deliveries)  | Google orders the visits with locations from the branch and back (Routes API waypoint optimisation, up to 25), with the run's length and time.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Nearest-next from the branch (straight-line distance). Visits without a location come last.                                                                                            |

The fee is set when the visit is booked and kept on it (`fee.basis`): changing the bands later doesn't change visits
already booked.

### Google Cloud steps (once, by the owner)

These are also in the owner's list of manual steps, docs/DEPLOYMENT.md (_Optional: Google Maps for home delivery_).

1. In the Google Cloud console, open the project the key will belong to (StoryMaze's own Firebase project is fine) and
   make sure billing is on.
2. **APIs & Services → Library**: enable **Places API (New)**, **Geocoding API** and **Routes API**.
3. **APIs & Services → Credentials → Create credentials → API key**. Edit it: under _API restrictions_ choose
   _Restrict key_ and tick only those three APIs. Leave _Application restrictions_ at _None_: the calls come from Cloud
   Functions, which have no fixed address or referrer, and the key never reaches a browser.
4. **Quotas**: set a daily cap on each of the three APIs, and a **budget alert** on the billing account, so a mistake
   can't run up a bill.
5. In StoryMaze: **Settings → Platform → Maps**, paste the key, tick _Use Google Maps_, save, then **Try the key**.
6. **Master control → Modules**: switch **Delivery maps** on for the organization or the branches that should use it.

To stop using Maps, untick _Use Google Maps_ (the key is kept) or switch the module off. To change the key, paste the
new one and save; delete the old one in Google Cloud.

## 9. Handover code

Where a branch turns on **Handover code** (§1), a visit sent out with the branch's own rider gets a 4-digit code. The
member sees it in the member app (Home delivery, while the visit is on its way, `me-handoverCode`) and gives it to the
rider at the door; the rider enters it on My deliveries (`deliveries-checkCode`) before they can mark the visit
delivered (`HANDOVER_NEEDED` otherwise). Courier apps and other couriers don't use it.

- The code is never stored: a random nonce on the visit gives it with the sealing key, and a try is checked against its
  keyed digest (`handover.hash`). Someone who can read the visit learns neither the code nor a way to test the 10,000
  codes without the key.
- Each wrong try is counted (a replay of the same try is not counted again; two tries at once are both counted). After
  **5** wrong tries the code is **locked**: even the right code is refused (`HANDOVER_LOCKED`).
- Someone with `delivery.manage` at the branch can **Confirm handover** without the code, with a reason (the member can't
  open the app, or the code was locked); it is audited (`delivery.handoverConfirmed`). Each try is audited too
  (`delivery.handover`, whether it was right, never the code).
- The visit keeps how it was handed over: `handover.status` VERIFIED (with who and when) or CONFIRMED (with who and why).

## 10. Shop orders on a visit

Where the members' shop is on (docs/SHOP.md), staff can put a member's paid order on the member's next visit that
hasn't gone out (`shop-addToDelivery`). The order is written on the visit (`shopOrders`, D81), in the same
transaction, so the visit carries what to pack (`delivery/shopOrders.ts`; the shop depends on delivery, never the
other way round).

- **Board and dispatch**: the visit's card shows _Shop orders to take_ with each order's number and items, and the
  dispatch window says _Pack these shop orders in the bag too_. The rider's _My deliveries_ shows them the same way.
- **The report** (`deliveries-report`, `shopHanded`: the orders handed over): a delivered visit lists its shop orders,
  ticked; the rider unticks one the member didn't get. Each is stored `DELIVERED` or `NOT_DELIVERED`; a visit that
  couldn't be done stores them all `NOT_DELIVERED` (naming any is refused), and an order not on the visit is refused.
  The audit entry keeps each order's number and outcome.
- **Courier apps**: when the courier drops a delivery's bag at the member, its shop orders read `DELIVERED`; a pickup's
  bag goes to the branch, so they read `NOT_DELIVERED`.
- **What the shop does with it**: the shop job hands an order over (its items leave the stock as sold) only once its
  entry reads `DELIVERED`; once the visit is over without that (not handed over, failed, cancelled), the order comes
  back to _Paid_ with its items still held, to collect or put on the next visit. While the visit is out, the order
  can't be handed over at the counter or cancelled (`ON_DELIVERY`); before it goes out, handing it over or cancelling
  it takes it off the visit.
