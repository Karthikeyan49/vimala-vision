# UI component guide — the right control for each use

Every field, detail view and pop-up in the ERP uses the component that fits **what the value is** and
**what the person is doing**, not a plain text box by default. This guide is the rule. New screens follow
it; old screens were brought in line on 13 November 2026.

Components live in `frontend/src/components/forms` (inputs), `components/erp` (dialogs, drawers, pickers),
`components/raymond` (field wrapper, lists) and `components/mobile` (phone apps). Import inputs from
`@/components/forms`.

**One rule above all: a swap never changes what is saved.** Every component here hands back the same
string the old `<Input>` did ("2026-11-13", "450.00", "9842012345"), so the request body stays the same.

## 0. Start with Purchase Orders

Use the handlers and data from the page you are changing. The examples below use names from `pages/purchase/`.

**List · PurchaseOrders.tsx**

`Screen` adds the shared `PageHead`. Keep search and one `mainFilter` visible. `moreFilters` gets a counted Filters button. Older `filters` split automatically. Use `ListTabs` for status or `StageRow` for stages with server counts. Put that key in `tabKeys`. Orders the server knows that no heading gives (due date, age) go in `moreSorts`: behind Filters, and in the phone's Sort. Give sortable columns a `sortKey` and optional columns `minor: true`. Use `rowActions` for the Actions menu.

```tsx
<Screen code="PU-01" title="Purchase Orders" description="Track orders and deliveries.">
  <ListShell list={list} columns={columns} rowHref={r => `/purchase/orders/${r.id}`}
    searchPlaceholder="Order number, supplier or item…"
    mainFilter={<PartyPicker role="supplier" placeholder="All suppliers" create={false}
      value={supplier} clearLabel="All suppliers"
      onChange={p => list.setFilter("supplier_id", p ? String(p.id) : "")} />}
    moreFilters={<LocationSelect placeholder="All locations" create={false} mine includeInactive
      value={Number(list.filters.location_id) || null}
      onChange={id => list.setFilter("location_id", id ? String(id) : "")} />} />
</Screen>
```

**Record · PurchaseOrderDetail.tsx**

`RecordRoute` turns the same drawer into a page. Pass up to four header `facts`, four `figures` and optional `side` panels. Keep the next action in `next` only. `Pipeline` marks one step as the current one, shows later steps that have begun as "part done", and places it under the steps. `actions` uses `ActionBar` to fold extra buttons into More; a page's own `RowActionsMenu` or `ListExport` takes them instead, so there is one menu. `MiniTable` makes cards when a table cannot fit. Use `CardTable` for custom table markup.

```tsx
<RecordRoute backTo="/purchase/orders" backLabel="Purchase Orders">
  <RecordDrawer open onOpenChange={() => undefined} title={po.po_no}
    subtitle={po.supplier_name} badge={<StatusBadge value={po.status} />}
    figures={[{label: "Order total", value: inr(po.total)}, {label: "Billed", value: inr(billed)},
      {label: "Paid", value: inr(paidTotal)}, {label: "Received", value: amount(got)}]}
    next={<NextStepBanner step={step} action={stepButton} />}
    side={<Panel title="Details">{po.location_name}</Panel>}>
    <Pipeline title="Order progress" label="Purchase pipeline" steps={pipeline(po, billsLink)} />
    <Panel title="Items"><MiniTable rows={po.lines} columns={[
      {label: "Item", render: l => l.item_name},
      {label: "Ordered", align: "right", render: l => qty(l.qty, l.uom)}
    ]} /></Panel>
  </RecordDrawer>
</RecordRoute>
```

**Form · PoForm.tsx**

Use `FormPage` for a page, or `FormDialog` under `FormRoute` to share fields with a popup. `FieldGroup` makes a section with two columns. Use `cols={1}` for lines and `collapsible` with `summary` for optional details. Omit the page's `summary` for full width. Carry over known values, keep them editable and pass the save key from `onSubmit` to the API.

```tsx
<FormPage title="New purchase order" backTo="/purchase/orders" backLabel="Purchase Orders"
  dirty={dirty} onCancel={onCancel} submitLabel="Save draft" onSubmit={submit(false)}
  summary={<FormSummary rows={[{label: "Total", value: inr(grandTotal), strong: true}]} />}>
  <FieldGroup title="Supplier and delivery" icon={Truck}>
    <Field label="Supplier" required className="sm:col-span-2">
      <PartyPicker role="supplier" value={form.supplier_id} onChange={chooseSupplier}
        selectedLabel={form.supplier_name} />
    </Field>
    <Field label="Order date" required>
      <DateInput value={form.po_date} onChange={v => set("po_date", v)} />
    </Field>
  </FieldGroup>
</FormPage>
```

Use the pickers in `erp/Pickers` inside forms. `QuickCreate` checks permissions, opens the shared popup and returns the new choice. For free text saved with the item, use `SuggestSelect what="category"` or `what="colour"`.

---

## 1. Inputs — what kind of value is it?

| The value is… | Use | Not |
|---|---|---|
| Free text: a name, a description, a short note (one line) | `<Input>` | — |
| Several lines: notes, address, remarks, terms, a reason | `<Textarea rows={2–4}>` | a one-line `<Input>` |
| **Money** (rate, price, amount, cost, salary, limit, charges, opening balance) | `<MoneyInput>` — ₹ inside, right-aligned, two decimals; `allowNegative` where the amount can be below zero (opening balance in overdraft, adjustment, difference) | `<Input type="number" step="0.01">` |
| **A count or quantity with a unit** (pcs, m, sets, kg) | `<NumberStepper uom="pc">` — −/+, unit inside, pieces stay whole | `<Input type="number">` |
| A whole number that is not a quantity (days, months, priority, slab, day of month) | `<NumberStepper uom="days" min max>` (the unit label is free text) | `<Input type="number">` |
| A measurement (inches / cm: chest, waist) | `<Input inputMode="decimal">` with the unit in the label, e.g. "Chest (in)" — or `NumberStepper step={0.5} uom="in"` | `type="number"` spinners |
| **A percentage** (GST rate, discount, wastage, commission, TDS) | `<PercentInput max={100}>` | `<Input type="number">` |
| Quantities per size (school order books: 22 24 26 …) | `<SizeQtyGrid>` | a row of separate boxes |
| **One date** | `<DateInput>`; add `presets` (shown on the calendar) where people usually pick a near date: due / delivery / expected → `["today","+7","+30"]`, record dates → `["today","yesterday"]` | `<Input type="date">` |
| **A date range** (report, statement, list filter From–To) | `<DateRangeInput from to onChange={(f,t)=>…}>`: This week, Last month… are on its calendar; `presets` puts some beside it | two separate date boxes |
| A date filter on a list's filter bar (single date) | `<DateFilter>` (keeps the filter bar's sizing) | — |
| **A month** (payroll, GST return, reconciliation, targets) | `<MonthInput>` | `<Input type="month">` |
| **A time** (shift start, check-in, schedule) | `<TimeInput>` | `<Input type="time">` |
| **A mobile number** | `<PhoneInput>` — +91, digits only, 10 | `<Input>` / `type="tel"` without cleaning |
| An e-mail | `<Input type="email" autoComplete="email">` | plain `<Input>` |
| **An official code**: GSTIN, PAN, IFSC, HSN/SAC, vehicle no., Udyam no., SKU typed by hand | `<CodeInput length kind="gstin"? extra="-">` — capitals, fixed-width font | `<Input>` |
| A number-only official code: e-way bill no. (12 digits), e-invoice acknowledgement no. | `<CodeInput digitsOnly length={12}>` — digits only, numeric keypad, fixed-width font | `<Input inputMode="numeric">` |
| A password / secret key | `<Input type="password" autoComplete="new-password">` | — |
| A barcode to scan | `<Input autoFocus inputMode="none"? >` with Enter to submit (scanners type + Enter) | — |
| A value that is computed or taken from the record (not editable) | `<ReadonlyValue>` (or a fact in the drawer) | a disabled `<Input>` |

### Controls must look like controls (owner's standard, 15 Nov 2026)
Anything a person can press must be recognisable as pressable, and the one that is chosen must be obvious at a glance —
without hovering and without reading aria labels. Colour never works alone (also a weight or an icon change).
- **A choice among options** (`SegmentedControl`, `ChoiceChips`, a mode switch, a filter chip, a period or tab-like
  toggle): the chosen option is a **solid blue button** (`bg-primary text-primary-foreground`, semibold); every other
  option is a visible button too — white / card background, a border, normal text colour, a hover state, `cursor-pointer`.
  Never plain grey text on a grey track. A disabled option is dimmed *and* says why (`title`).
- **Tabs** (`ListTabs`, `DetailTabs`): the selected tab is blue, semibold and underlined (or filled); the others are
  clearly clickable (visible text colour, hover background / underline), with their counts.
- **Buttons**: buttons must look clickable at a glance — never plain text or unstyled white boxes for in-app actions (including file-upload `<label>` buttons, which use `buttonVariants({ variant: "outline", size: "sm" })`). Choose the variant by role:
  - **`default`** (solid primary blue): the single main action of a screen, drawer, or dialog, or the **chosen** state of a toggle (`chosen ? "default" : "outline"`) / active page.
  - **`outline`** (blue-tinted: blue border, soft blue background, crisp blue text, deeper tint on hover): standard secondary actions and unchosen toggle buttons.
  - **`destructive`** (solid red): confirming a destructive action inside a confirmation modal.
  - **`destructiveOutline`** (red-tinted: soft red background, red text, red border): secondary **Remove**, **Delete**, **Write-off**, or **Cancel-a-record** buttons on a page or row (use neutral/secondary dialog Close/Cancel buttons for dismissing a modal or form without modifying a record).
  - **`field`** (neutral border + card background): form field triggers built on `Button` (comboboxes, selects, pickers, date triggers) so inputs stay neutral alongside action buttons.
  - **`secondary`**: neutral tinted fill when an alternate neutral surface is intentionally needed.
  - **`ghost`**: icon-only toolbar/chrome buttons (`size="icon"`, e.g. top navbar, workspace tab strip, dialog close), dropdown menu items (`DropdownMenuItem asChild`), sidebar/tab items, and table sort headers. Do not use `ghost` for text actions; icon-only buttons need a border or hover background, an `aria-label`, and a `title`.
  - **`link`**: navigation links opening a record; do not use `link` for in-app actions.
- **A button's label is never cut off** (owner, 15 Nov 2026, from the "+ New item" pop-up where "Fabric · metres" showed as
  "Fabric · me…"). A control that holds a label grows to fit it, or wraps: options of a `SegmentedControl` move to a second
  row when the row is too narrow (`flex-wrap`, each option sized to its label), a very long label wraps onto a second line inside
  its button, a toolbar wraps. `truncate` / `text-ellipsis` / `line-clamp` is for VALUES (a record's name in a table cell, a picker's
  chosen name — always with `title` showing it in full), never for the label of a button, tab, chip or option. Where space is
  truly limited (the page-tab strip, a compact toolbar) the label is shortened on purpose (`shortLabel`) or replaced by an icon, and
  the full text is in `title` and `aria-label`.
- **Rows and cards that open something**: `cursor-pointer` and a hover background (`rowOpenProps`).
- A control that looks pressable but is not (a badge, a label) must not look like a button: no border-and-hover styling.

## 2. Choices — how many options, and can they grow?

| The choice is… | Use | Not |
|---|---|---|
| **Yes / no** setting (active, POS enabled, needs labelling, tax included) | `<SwitchRow label hint>` (in a form) or `<Switch>` in a table cell | a checkbox, a Yes/No dropdown |
| A tick in a list (pick rows, "I have checked") | `<Checkbox>` (never raw `<input type="checkbox">`) | a switch, a raw HTML checkbox |
| **2 – 5 fixed options**, one of them (type, mode, channel, gender, payment method, priority) | `<SegmentedControl options>` — compact inline segmented track (`fullWidth={false}` by default; never stretched into wide text-box buttons across a full row); ≥ 4 long labels → `<ChoiceChips>` | `<NativeSelect>`, raw `<input type="radio">`, full-row stretched buttons |
| **Several of a short fixed list** (roles, days of week, sizes to include) | `<ChoiceChips multiple>` | several checkboxes in a row, a multi-select |
| 6 – ~20 fixed options (status lists, states of India, categories in a filter) | `<NativeSelect>` (the app's searchable dropdown; 6 or fewer opens without search) | — |
| **A record** that the list of can grow: item / size, party, customer, supplier, student | the picker: `<VariantPicker>`, `<ItemPicker>`, `<PartyPicker role>`, `RecordCombobox` (search as you type, "+ New …" where allowed) | a `<NativeSelect>` loaded with every record |
| A location / staff member / school / reference list (bounded, known) | `<LocationSelect>`, `<StaffSelect>`, `<SchoolSelect>`, `<RefSelect>` | a hand-built `<NativeSelect>` of the same list |
| Free text with suggestions (category, colour, brand, season, HSN, transporter) | `<SuggestSelect used suggestions>` — the app's dropdown: saved values, then common choices; a typed new value can still be used | `<datalist>` (the browser draws its own list, away from the box), a plain box that makes people retype, a closed select |

Rule of thumb for 2–5 options: if every option fits on one row at the field's width, it is a
`SegmentedControl`; otherwise `ChoiceChips`. A filter bar above a list keeps `NativeSelect` / `ListTabs`
(tabs for the main status split, dropdowns for the rest).

Inside a cell of a line table (`LineEditor`: GST %, QC result, fit), a fixed short list stays a compact
`NativeSelect` — segmented buttons or chips do not fit a cell. The same list in the form above the lines follows
the rule (SegmentedControl / ChoiceChips).

**A picker never hides records behind a silent cap** (owner, 15 Nov 2026: "not all items show in the PO line, but I can
search"). A picker that searches the server loads 30 at a time and says so in its footer — "Showing 30 of 105 — type to
narrow" with a "Show more" button; the next 30 also load by themselves when the list is scrolled to its end or ArrowDown is
pressed on the last option, and the footer disappears when everything is loaded. Build one with `useAsyncOptions` +
`pickerPage` / `PagedRecordCombobox` (`components/erp/Pickers.tsx`) over a search endpoint that takes `page` and returns
`pagination.total`; never `limit: 25` with no way to see the rest.

### Cascading choices — when one field narrows another
Whenever a dropdown or picker depends on an earlier field on the same form or filter bar, narrow it automatically:
1. **Filter on the server when the list is paged or can grow.** Pass the parent filter props supported by the shared pickers:
   - `<ItemPicker schoolId includeGeneral category types>` (`/items`)
   - `<VariantPicker itemId category schoolId locationId partyId types>` (`/variants/search`)
   - `<StaffSelect department locationId excludeId>` (`/staff/options`)
   - `<StudentPicker schoolId strictSchool studentClass>` (`/students/lookup`)
   - `<LocationSelect excludeIds partyId schoolId types>` and `<UnitSelect excludeIds>`
   - `<PagedRecordCombobox path params>` for supplier POs, customer invoices, patterns, etc.
2. **Clear invalid child values on parent change.** Changing a School clears Student / Pattern / Agreement / invalid Packages; changing From location / From account clears To if equal; changing Department clears Staff from other departments; mutually exclusive scopes (School vs School group) clear each other.
3. **Say what to choose first when empty.** If a child control has no valid choices until its parent is picked, disable it and show a plain prompt naming the parent (`"Choose a garment first"`, `"Choose a school first"`, `"Choose From location first"`, `"Choose a supplier first"`).
4. **Never use raw HTML `<select>`, `<datalist>`, `<input type="checkbox">`, or `<input type="radio">`** — always use the shared components (`NativeSelect`, `SuggestSelect`, `Checkbox`, `SegmentedControl`, `ChoiceChips`, `SwitchRow`).

## 3. Showing a record — where do its details appear?

| Situation | Use |
|---|---|
| A row in a list is clicked to see the record | **its own detail page** `/module/things/:id` (the default, owner 15 Nov 2026) — `<RecordDrawer>` rendered under `<RecordRoute>` draws itself as the page. Title = the record's name or number, `badge` = status, `subtitle` = code · type · place, `actions` = the next steps as buttons. A right-side drawer only for a **small record** or a **quick look** (see below) |
| The record's plain facts | `<Facts items cols={2|3}>` inside the drawer — label above value; empty shows "—" |
| A titled part of the drawer (Business, Tax, Lines, History) | `<DrawerSection title action>` |
| A small table inside the drawer (lines, payments, history) | `<MiniTable rows columns empty>` |
| The record has 3+ distinct parts (profile / orders / invoices / prices) | `<DetailTabs>` inside the drawer; first tab = Profile / Summary |
| Key figures of the record (outstanding, credit left, totals) | `<FigureRow items>` at the top of the drawer; `tone="warn"` for problems |
| A document that moves through stages (PO, job card, production plan) | `<Pipeline steps>` in the drawer or page |
| A record that needs a whole screen (a PO with many lines, the supplier dashboard, the POS, a plan) | its own hand-built page (`PurchaseOrderDetail`, `VendorDetail`); `FormPage` to create |
| A record on a phone app | a page with `HeroBar` / `TopBar`, `Block` + `BlockFacts`, `ActionBar` + `BigButton` at the bottom |
| Status of anything | `<StatusBadge value>` — never coloured text by hand |
| What a rule checks (shown at the end of a drawer) | `<Checks items>` |

**Page or drawer (owner's standard, 15 Nov 2026).** A record opened from a list is a full page by default: back link,
title with status, next steps as buttons, key figures, tabs, tables of related records. Keep the right-side drawer only
when **all** of these hold: the record is small (one block of facts, no `DetailTabs`, no table of related records, no
workflow steps beyond Edit / Delete) **or** it is a quick look opened from inside another screen where leaving would
lose the person's place. When in doubt, a page. A record with money, documents, history or stages is never a drawer.

How (no rewrite): the details stay one `RecordDrawer` component (`export function XDrawer({ id, onClose, … })`); a small
`XDetailPage` renders it inside `<RecordRoute backTo backLabel code>` from `@/components/erp/recordSurface`
(`onClose` → navigate back to the list); the list's row click does `navigate(`/module/things/${r.id}`)`; the list
calls `useOpenRedirect((id) => `/module/things/${id}`)` (`@/hooks/useOpenRedirect`) so every old `?open=ID` link, and a
form that returns to its list, lands on the page. Add the route in `routes/<module>.tsx` after the list route, with the
list's permission and hub. Worked example: `pages/purchase/RequisitionDetailPage.tsx` + `ReqDrawer` in Requisitions.tsx.
A record that needs more than its drawer (the supplier dashboard, a PO) has its own hand-built page instead.

## 4. Pop-ups — which kind, which size?

| The person is… | Use | Size / variant |
|---|---|---|
| Creating or editing a screen's own record (a PO, an order, a supplier, an item …) | its own **page** — see §7 | the form is still written with `FormDialog`; `<FormRoute>` draws it as a page |
| Adding a missing related record from inside a form ("+ New supplier") | a pop-up with that record's **full** form — see §7 | `size="lg"` |
| A small action on one record (≤ 8 fields, no lines: one payment, a status step, a size) | `<FormDialog>` | `size="md"` (default); 1–3 fields → `"sm"` |
| Doing an action that needs only a reason (cancel, reject, write-off, reverse) | `askReason({ title, submit, destructive })` from `@/lib/confirm`, or `<ReasonDialog>` when it already sits in JSX | destructive = red button |
| Confirming something that cannot be undone or affects others (delete, remove, post, send, close batch, regenerate a secret) | `confirmAction({ title, body, confirmLabel, destructive })` from `@/lib/confirm` | `destructive: true` for delete / remove / cancel |
| Confirming something harmless | nothing — just do it and show a toast | — |
| Choosing one of a row's actions (3 or more) | `<RowActionsMenu>` (⋮) | 1–2 actions → buttons |
| A quick one-field change in place (rename, set a date) | `<Popover>` with the field and Save | — |
| Exporting a list | `<ListExport spec list>` (the ⋮ in the list header) | — |
| Printing | `PrintPreviewDialog` / the print routes | — |
| Told the outcome | `toast.success / toast.error` (sonner) | an error that needs reading stays inline in the dialog (FormDialog does this) |
| Warned about something before saving (over credit, duplicate GSTIN) | inline amber box in the form, or the server warning FormDialog already shows with "Continue anyway" | — |
| On a phone | bottom `Sheet` for pickers, full page for forms, `ActionBar` for the main button | — |

**Never** `window.confirm`, `window.prompt` or `window.alert`. Never a hand-built `<Dialog>` for a form —
`FormDialog` gives the idempotency key, the busy state, server errors and warnings for free. A raw
`<Dialog>` is only for something that is not a form (a picture, a print preview, a scanner view).

### Camera scanning

Use `CameraScanButton` beside a barcode input and pass its existing scan handler to `onScan`. Keep the input
available for typing and keyboard scanners. Use `continuous` for counting or scanning several pieces in a row.
The button appears when the browser can use the camera.

## 5. Layout inside a form

- Label every field with `<Field label required error hint>`; put the unit or format in the label
  ("Lead time (days)") or the hint, not in a placeholder alone. The Field's label names the control inside and its
  hint / error describes it — no ids to pass (`lib/fieldLabel.ts`). A cell of a `LineEditor` is named by its column
  heading the same way. A control with no Field and no column heading takes `aria-label` (every shared input,
  dropdown and picker accepts it).
- Related fields share a row: `grid sm:grid-cols-2` (or `3` for short ones). A long form is split into
  `FieldGroup`s in the order the person fills it in.
- Details most entries skip (pricing and transport on a goods receipt) use `<FieldGroup collapsible summary={…}>`:
  closed at first, nothing typed is lost, and the closed heading says what is set — always when posting will
  change something (selling prices). Pass `forceOpen` when the server refuses a field inside.
- Money, quantities and percentages are right-aligned (the components do this).
- **Size a box to its value** (14 Nov 2026). A box is as wide as the longest value people type, never the whole row
  for a short value, and never so narrow that the value is cut off:
  - The shared boxes cap themselves (`components/forms/widths.ts`): quantity 12rem, amount 15rem, percent 9rem,
    mobile 16rem, date 13rem; a `CodeInput` with `length` fits that many letters. Inside a table cell the cap goes
    and the column decides.
  - A plain `<Input>` for a short value gets a width class: PIN `max-w-[8rem]`, account number / IFSC / reference
    no. `max-w-xs`, a size or short code `max-w-[10rem]`.
  - Line-table columns must hold the longest real value without cutting it. Minimum column widths: quantity
    `w-32` (with a unit `w-36`), rate / amount `w-36`, percent `w-24`, date `w-40`; the item / description column
    is the one left to grow. Check with "1,25,000" pcs, "12,50,000.50" ₹ and "12.75" %.
  - Short fields sit side by side (`grid sm:grid-cols-2|3|4`), so a quantity or date is not alone on a full row
    with empty space beside it.
  - A long name in a narrow box (a picker, a table cell) is cut with "…" and shows in full on hover (`title`), or
    wraps; it never runs under the next box.
- `NumberStepper` shows a small ▲ / ▼ pair at the right edge (wider on a touch screen); the arrow keys step it,
  Shift steps by 10.
- The first field has `autoFocus` in a dialog; Enter in the last field submits where the component
  supports `onEnter`.
- Placeholders show an example value ("98420 12345", "33ABCDE1234F1Z5"), not the label again.

## 6. Checklist for a screen

1. Every `<Input type="number">` → MoneyInput / NumberStepper / PercentInput (§1).
2. Every `<Input type="date|month|time">` → DateInput / DateRangeInput / MonthInput / TimeInput.
3. Every phone / GSTIN / PAN / IFSC / HSN box → PhoneInput / CodeInput.
4. Every `<NativeSelect>` with 2–5 fixed options → SegmentedControl / ChoiceChips; with records that grow → a picker.
5. Every Yes/No dropdown or checkbox setting → SwitchRow.
6. Every `window.confirm / prompt / alert` → confirmAction / askReason / toast.
7. Every hand-built form `<Dialog>` → FormDialog; dialog size fits the field count (§4).
8. Row details open in a RecordDrawer with Facts / DrawerSection / MiniTable / DetailTabs (§3).
9. Nothing that is saved changes: same keys, same string values, same endpoints.
10. The screen's New / Edit opens on its own page (§7); its list has the create button in the header.
11. Pickers inside forms keep their built-in "+ New …" (§7) — never a cut-down quick form.
12. Every dependent dropdown/picker narrows by its parent (server-filtered when paged), clears invalid child values on parent change, and disables with `"Choose <parent> first"` when the parent is empty (§2).

## 7. Where a form opens — page or pop-up (owner's standard, 13 Nov 2026)

**Rule 1 — a screen's own New / Edit opens on a page of its own.** Create PO, create sales order, new supplier,
new item, new work order … each has `/module/things/new` and `/module/things/:id/edit`. The page has a
"← back" link, the title and code chip, the form in sections, and Save / Cancel at the end of the form, after the
last field; closing or reloading the tab with unsaved typing asks first. Saving goes back to the list with the
saved record open (`?open=<id>`), or to the record's own page when it has one.
- The Save / Cancel bar never floats over the fields: it scrolls with the page (owner, 15 Nov 2026). The same holds
  for the phone screens' `ActionBar`.
- A form page uses the full width of the screen, like the lists and the purchase order page — it is not centred in
  a narrow column (owner, 15 Nov 2026). Boxes for short values still cap themselves (§5).

How (no rewrite of the form):
- the form component stays a `FormDialog` form (`function XForm({ form, setForm, onDone })`);
- a small page component renders it inside `<FormRoute backTo backLabel code dirty>` from
  `@/components/erp/formSurface` — FormDialog then draws itself as a page (FormPage);
- `useFormRouteNav(back)`: `setForm(null)` → `nav.close()`, `onDone(id)` → `nav.saved(id)`;
- the list's "New …" button and the drawer's "Edit" navigate to the routes; add both routes to
  `frontend/src/routes/<module>.tsx` with the create permission.
- Worked examples: `pages/sales/SalesOrderFormPage.tsx` (with `SoForm` in SalesOrders.tsx) and
  `pages/purchase/PurchaseOrderForm.tsx`.

**Rule 2 — a related record added from inside a form opens in a pop-up, with its FULL form.** While making a
PO the supplier is missing: "+ New supplier" in the supplier picker opens the same form as Suppliers → New supplier
(every field it asks), and the saved supplier is chosen at once. Built into the pickers — `PartyPicker`
(supplier, job worker, customer; a picker for any contact offers "+ New contact" — the full contact form, where the
person ticks what the contact is), `ItemPicker`, `VariantPicker`, `StudentPicker`, `SchoolSelect`,
`LocationSelect`, `StaffSelect` — and shown only inside a form, to people allowed to create that record
(`components/erp/QuickCreate.tsx`). Never build a cut-down "quick" form; `create={false}` hides it where adding
makes no sense. Inside a "+ New …" pop-up, a picker of the same kind of record offers no "+" again (a new location's
"Parent / region" lists the existing ones only; contacts of every role count as one kind) — no pop-up inside a pop-up
of the same record.

**Rule 3 — every list of records people create by hand has its create button** in the header
(`<Screen actions>`). A record made only from another document (an invoice from a dispatch) shows instead a
button to where it is made ("Make from a dispatch →").

**A form that starts with a choice** (which PO to receive, which order to pack, whom to measure) asks it on the same
page first — `/purchase/receipts/new`, `/sales/dispatch/pack/new`, `/sales/measurements/new` — and then moves on to
`?po=` / `/:soId` / `?customer=` on that page; it is not a pop-up in front of the list.

**Stays a pop-up:** an action on one record with no lines and up to ~8 fields (record one payment, receive back,
approve, a reason, a status step), a small setup row (a size, a holiday, a leave type), and confirmations (§4).


## 8. Working scope — the location and school that stay while you move between pages (owner, 15 Nov 2026)

In **Inventory, Production and Sales** a person works at one shop, warehouse or unit, or for one school, for hours. They choose it
once in the tab strip under the header, just left of "Clear all" ("Working in: Karur Warehouse · Green Park Public School") and every list in those modules that can be
filtered by location or school follows it, on every page, until they change or clear it. The choice is kept per user (browser
storage) and across browser tabs.
- One value for each of `location_id` and `school_id`; "" means everything. `lib/scope.ts` lists the modules where it applies
  (`SCOPED_MODULES`) — add a module there to extend it.
- A list built on `useServerList` follows it automatically for the filter keys it declares. The page's own Location / School
  dropdown shows the same value and changing it changes the scope, so the two never disagree. A link with `?location_id=5` sets
  it. "Clear filters" clears it. A page that needs a value of its own (a counter, a from / to pair) opts out with the `scope`
  option. A list outside these modules is untouched.
- It filters lists only. It does not fill or restrict a new record's own location, a POS counter or a transfer's two ends.
- The pill is a visible button; when something is chosen it is tinted and names the choice, with a ✕ to clear. The tab strip stays up on these pages even with one tab open, so the pill is always reachable.
