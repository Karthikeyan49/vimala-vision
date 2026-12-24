import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SampleKits, { KitDrawer, NewKitDialog, ReturnKitDialog } from "./SampleKits";
import { DevDrawer } from "./ProductDev";
import { CampaignDrawer } from "../messages/Campaigns";
import WorkRequestDetailPage from "./WorkRequestDetailPage";
import { blankTemplate, ChecklistForm, RunDrawer } from "./Checklists";
import StaffTasks from "./StaffTasks";
import StaffToday from "./StaffToday";

const getMock = vi.fn();
const postMock = vi.fn();
const putMock = vi.fn();
const listFetcherMock = vi.fn();

const authState = vi.hoisted(() => ({
  role: "owner",
  user: { user_id: 1, id: 1, name: "Karthi Owner", role: "owner", email: "owner@rv.in", locations: [{ id: 1, name: "Karur Shop" }] },
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: authState.user,
    role: authState.role,
    can: () => true,
    logout: vi.fn(),
  }),
}));

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...args: unknown[]) => getMock(...args),
    post: (...args: unknown[]) => postMock(...args),
    put: (...args: unknown[]) => putMock(...args),
    delete: vi.fn(),
  },
  listFetcher: (endpoint: string) => (...args: unknown[]) => listFetcherMock(endpoint, ...args),
}));

vi.mock("@/lib/api/files", () => ({
  filesApi: {
    list: vi.fn().mockResolvedValue([]),
    upload: vi.fn().mockResolvedValue({ id: 77 }),
    cachedUrl: vi.fn().mockResolvedValue("blob:thumb"),
    blob: vi.fn().mockResolvedValue(new Blob(["ok"], { type: "image/jpeg" })),
    remove: vi.fn().mockResolvedValue(undefined),
  },
  preparePhoto: vi.fn().mockResolvedValue({ file: new File(["a"], "p.jpg", { type: "image/jpeg" }), thumb: null }),
}));

describe("PB3 Samples, Product Dev, Campaigns, Checklists, Tasks & Staff App", () => {
  beforeEach(() => {
    authState.role = "owner";
    authState.user = { user_id: 1, id: 1, name: "Karthi Owner", role: "owner", email: "owner@rv.in", locations: [{ id: 1, name: "Karur Shop" }] };
    getMock.mockReset();
    postMock.mockReset();
    putMock.mockReset();
    listFetcherMock.mockReset();
    getMock.mockResolvedValue({ data: [] });
    listFetcherMock.mockResolvedValue({ data: [], pagination: { page: 1, per_page: 25, total: 0, total_pages: 1 }, summary: {} });
  });

  it("renders SampleKits total_qty, overdue_return, per-item ReturnKitDialog and dev_version_id picker", async () => {
    listFetcherMock.mockImplementation((endpoint: string) => {
      if (endpoint === "/sample-kits") {
        return Promise.resolve({
          data: [
            {
              id: 41,
              kit_no: "SK-0041",
              name: "Blazer Demo Kit",
              location_id: 5,
              location_name: "Karur Samples",
              location_code: "KRR-SMP",
              custodian_staff_id: 2,
              custodian_name: "Ravi",
              current_school_id: 9,
              current_school_name: "Bharani Vidyalaya",
              current_lead_id: null,
              current_lead_name: null,
              current_opportunity_id: null,
              current_opp_no: null,
              status: "out",
              issued_at: "2026-05-01 10:00:00",
              expected_return_date: "2026-05-05",
              overdue_return: true,
              all_ready: true,
              item_count: 1,
              total_qty: 6,
              kept_qty: 1,
              written_off_qty: 0,
              pending_approvals: 0,
              created_at: "2026-05-01 09:00:00",
            },
          ],
          pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 },
          summary: { counts: { all: 1, in_stock: 0, out: 1, overdue: 1, pending_approvals: 0 } },
        });
      }
      return Promise.resolve({ data: [], pagination: { page: 1, per_page: 25, total: 0, total_pages: 1 }, summary: {} });
    });

    render(
      <MemoryRouter>
        <SampleKits />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/1 line · 6 pcs/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Bharani Vidyalaya/i)).toBeInTheDocument();
    expect(screen.getByText(/Overdue/i)).toBeInTheDocument();

    // SampleKitDrawer opens per-item ReturnKitDialog
    getMock.mockImplementation((url: string) => {
      if (url === "/sample-kits/41") {
        return Promise.resolve({
          data: {
            id: 41,
            kit_no: "SK-0041",
            name: "Blazer Demo Kit",
            location_id: 5,
            location_name: "Karur Samples",
            location_code: "KRR-SMP",
            custodian_staff_id: 2,
            custodian_name: "Ravi",
            current_school_id: 9,
            current_school_name: "Bharani Vidyalaya",
            current_lead_id: null,
            current_lead_name: null,
            current_opportunity_id: null,
            current_opp_no: null,
            current_visit_id: null,
            status: "out",
            issued_at: "2026-05-01 10:00:00",
            expected_return_date: "2026-05-05",
            returned_at: null,
            overdue_return: true,
            all_ready: true,
            item_count: 1,
            total_qty: 6,
            kept_qty: 1,
            written_off_qty: 0,
            pending_approvals: 0,
            notes: null,
            version: 1,
            created_at: "2026-05-01 09:00:00",
            items: [
              {
                id: 101,
                kit_id: 41,
                variant_id: 12,
                dev_version_id: null,
                item_name: "Navy Blazer",
                sku: "BLZ-32",
                size: "32",
                colour: "Navy",
                description: "Navy Blazer (32)",
                qty: 6,
                kept_qty: 1,
                written_off_qty: 0,
                remaining_qty: 5,
                clean_pressed: true,
                size_tag_ok: true,
                barcode_ok: true,
                is_ready: true,
                notes: null,
              },
            ],
            moves: [],
            tasks: [],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    render(
      <MemoryRouter>
        <KitDrawer id={41} onClose={() => undefined} onChanged={() => undefined} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Return kit/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /Return kit/i }));
    await waitFor(() => {
      expect(screen.getByText(/What came back/i)).toBeInTheDocument();
    });
    // Once among the kit's items, once in the return pop-up.
    expect(screen.getAllByText(/Navy Blazer/i).length).toBeGreaterThan(1);

    // NewKitDialog offers Product-dev version mode
    render(
      <MemoryRouter>
        <NewKitDialog onClose={() => undefined} onCreated={() => undefined} />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("radio", { name: "Dev" }));
    expect(screen.getByText(/Pick product-dev sample version/i)).toBeInTheDocument();
  });

  it("renders ProductDev version item_name + size and attachments panel", async () => {
    getMock.mockImplementation((url: string) => {
      if (url === "/product-dev/18") {
        return Promise.resolve({
          data: {
            id: 18,
            dev_no: "PD-0018",
            title: "Medical Scrub Set",
            category: "medical",
            stage: "sample_made",
            school_id: null,
            school_name: null,
            party_id: null,
            party_name: null,
            lead_id: null,
            lead_name: null,
            item_id: 5,
            item_sku: "SCR-01",
            item_name: "Hospital Scrub",
            target_date: "2026-06-15",
            sample_cost: 450,
            owner_id: 1,
            owner_name: "Karthi",
            spec: null,
            notes: null,
            overdue: false,
            version: 1,
            created_at: "2026-05-01 09:00:00",
            versions: [
              {
                id: 90,
                dev_item_id: 18,
                version_label: "v1",
                status: "ready",
                variant_id: 22,
                variant_sku: "SCR-34",
                item_name: "Hospital Scrub",
                size: "34",
                sample_cost: 450,
                fabric_notes: "Cotton twill",
                changes_from_prev: null,
                created_at: "2026-05-02 10:00:00",
              },
            ],
            showings: [],
            work_orders: [],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    render(
      <MemoryRouter>
        <DevDrawer id={18} onClose={() => undefined} onChanged={() => undefined} onEdit={() => undefined} onMove={() => undefined} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Medical Scrub Set/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Sketches, spec sheets & sample photos/i)).toBeInTheDocument();
    expect(screen.getByText(/SCR-34 · Hospital Scrub \(34\)/i)).toBeInTheDocument();
  });

  it("renders CampaignDrawer audience counts and Reject / Send back button", async () => {
    getMock.mockImplementation((url: string) => {
      if (url === "/campaigns/7") {
        return Promise.resolve({
          data: {
            id: 7,
            campaign_no: "CMP-0007",
            name: "Class 6 Summer",
            channel: "whatsapp",
            status: "pending_approval",
            template_body: "Hello {name}",
            template_name: "class6_summer",
            filters: { class_name: "Class 6" },
            matched_count: 45,
            eligible_count: 30,
            skipped_no_consent: 10,
            skipped_duplicate: 5,
            queued_count: 0,
            sent_count: 0,
            delivered_count: 0,
            failed_count: 0,
            submitted_at: "2026-05-01 11:00:00",
            approved_at: null,
            approved_by_name: null,
            sent_at: null,
            created_by: 99,
            created_by_name: "Marketing Rep",
            created_at: "2026-05-01 10:00:00",
            version: 1,
          },
        });
      }
      if (url === "/campaigns/7/preview") {
        return Promise.resolve({
          data: {
            summary: { matched: 45, eligible: 30, skipped_no_consent: 10, skipped_duplicate: 5 },
            recipients: [],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    render(
      <MemoryRouter>
        <CampaignDrawer id={7} onClose={() => undefined} onChanged={() => undefined} onEdit={() => undefined} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Reject \/ Send back/i })).toBeInTheDocument();
    });
    expect(screen.getAllByText("30").length).toBeGreaterThan(0);
    expect(screen.getAllByText("45").length).toBeGreaterThan(0);
    expect(screen.getAllByText("10").length).toBeGreaterThan(0);
  });

  it("renders Approve, Decline, Escalate and Cancel actions on WorkRequestDetailPage", async () => {
    getMock.mockImplementation((url: string) => {
      if (url === "/work-requests/12") {
        return Promise.resolve({
          data: {
            id: 12,
            request_no: "WR-0012",
            type: "material",
            type_label: "Material / stock",
            title: "Need 20m navy ribbon",
            reason: "Low stock for assembly",
            impact: "Delays school pack",
            task_id: null,
            raised_by_staff_id: 8,
            raised_by_name: "Priya",
            decision_staff_id: 2,
            decision_name: "Karthi Owner",
            escalated: false,
            required_by: "2026-05-20",
            status: "pending",
            with: "Karthi Owner",
            decision_note: null,
            decided_by: null,
            decided_at: null,
            actions_taken: null,
            resolved_at: null,
            created_at: "2026-05-10 09:00:00",
          },
        });
      }
      if (url === "/tasks/people") {
        return Promise.resolve({ data: [{ id: 2, user_id: 1, name: "Karthi Owner", code: "ST-2", role_title: "Owner", department: "operations", location_id: 1 }] });
      }
      return Promise.resolve({ data: [] });
    });

    render(
      <MemoryRouter initialEntries={["/teams/tasks/requests/12"]}>
        <Routes>
          <Route path="/teams/tasks/requests/:id" element={<WorkRequestDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^Approve$/i })).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /^Decline$/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Escalate to Owner/i })).toBeInTheDocument();
    if (screen.queryByRole("button", { name: "More actions" })) fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.getByRole("button", { name: /^Cancel$/i })).toBeInTheDocument();
  });

  it("exposes needs_photo toggle in ChecklistForm and renders worker note & photo proof in RunDrawer", async () => {
    let currentForm = blankTemplate();
    currentForm = { ...currentForm, items: [{ task: "Clean counter", needs_photo: false }] };
    const setForm = vi.fn((next) => {
      if (next) currentForm = next;
    });

    render(
      <MemoryRouter>
        <ChecklistForm form={currentForm} setForm={setForm} onSaved={() => undefined} />
      </MemoryRouter>,
    );

    const photoBtn = screen.getByRole("button", { name: /Photo required for task 1/i });
    expect(photoBtn).toBeInTheDocument();
    fireEvent.click(photoBtn);
    expect(setForm).toHaveBeenCalled();
    expect(currentForm.items[0].needs_photo).toBe(true);

    getMock.mockImplementation((url: string) => {
      if (url === "/checklists/runs/88") {
        return Promise.resolve({
          data: {
            id: 88,
            template_id: 1,
            staff_id: 4,
            run_date: "2026-05-10",
            status: "done",
            done_at: "2026-05-10 09:30:00",
            verified_by: null,
            verified_at: null,
            verify_note: null,
            template_name: "Opening Shop",
            kind: "opening",
            weekday: null,
            staff_name: "Meena",
            staff_code: "ST-4",
            role_title: "Helper",
            supervisor_id: 2,
            location_id: 1,
            location_name: "Karur Shop",
            supervisor_name: "Ravi",
            verified_by_name: null,
            total_count: 1,
            done_count: 1,
            items: [
              {
                id: 501,
                run_id: 88,
                template_item_id: 10,
                task: "Clean entrance",
                sort_order: 1,
                needs_photo: true,
                done: true,
                done_at: "2026-05-10 09:20:00",
                note: "Entrance mopped and dry",
                file_id: 77,
                done_by_staff_id: 4,
                done_by_name: "Meena",
                entered_by_name: "Ravi",
              },
            ],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    render(
      <MemoryRouter>
        <RunDrawer id={88} meId={2} onClose={() => undefined} onChanged={() => undefined} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Note: Entrance mopped and dry/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Photo required/i)).toBeInTheDocument();
    expect(screen.getByText(/Entered by Ravi/i)).toBeInTheDocument();
    expect(screen.getByText(/Photo proof/i)).toBeInTheDocument();
  });

  it("supports ?run= deep-link, mobile task detail/subtasks and in-app supervisor review in StaffTasks without desktop kick-out", async () => {
    getMock.mockImplementation((url: string) => {
      if (url === "/checklists/today") {
        return Promise.resolve({
          data: {
            date: "2026-05-10",
            is_today: true,
            me: { id: 2, code: "ST-2", name: "Ravi", role_title: "Supervisor", department: "sales", location_id: 1, location_name: "Karur Shop", supervisor_id: null, supervisor_name: null },
            mine: [
              {
                id: 301,
                template_id: 1,
                staff_id: 2,
                run_date: "2026-05-10",
                status: "pending",
                done_at: null,
                verified_by: null,
                verified_at: null,
                verify_note: null,
                template_name: "Opening Counter",
                kind: "opening",
                weekday: null,
                staff_name: "Ravi",
                staff_code: "ST-2",
                role_title: "Supervisor",
                supervisor_id: null,
                location_id: 1,
                location_name: "Karur Shop",
                supervisor_name: null,
                verified_by_name: null,
                total_count: 1,
                done_count: 0,
                items: [
                  { id: 1, run_id: 301, template_item_id: 1, task: "Open shutters", sort_order: 1, needs_photo: true, done: false, done_at: null, note: null },
                ],
              },
            ],
            board: [],
            to_verify: [],
            summary: { counts: { total: 1, pending: 1, in_progress: 0, done: 0, verified: 0, returned: 0, missed: 0 }, to_verify: 0 },
          },
        });
      }
      if (url === "/my-work") {
        return Promise.resolve({
          data: {
            me: { id: 2, name: "Ravi", department: "sales" },
            checklists: [],
            tasks: [
              {
                id: 61,
                task_no: "TK-0061",
                title: "Arrange uniform racks",
                expected_result: "All sizes sorted",
                department: "sales",
                head_staff_id: 1,
                worker_staff_id: 2,
                worker_name: "Ravi",
                reviewer_staff_id: 1,
                reviewer_name: "Karthi",
                priority: "high",
                start_date: "2026-05-10",
                due_date: "2026-05-12",
                parent_task_id: null,
                ref_type: null,
                ref_id: null,
                status: "in_progress",
                reported_at: null,
                verified_at: null,
                verified_by: null,
                return_reason: null,
                returned_count: 0,
                subtask_count: 1,
                subtasks_done: 0,
                version: 1,
                created_at: "2026-05-10 08:00:00",
              },
            ],
            to_check: [
              {
                id: 62,
                task_no: "TK-0062",
                title: "Pack St. Mary's cartons",
                expected_result: "30 cartons sealed",
                department: "sales",
                head_staff_id: 2,
                worker_staff_id: 5,
                worker_name: "Selvam",
                reviewer_staff_id: 2,
                reviewer_name: "Ravi",
                priority: "normal",
                start_date: "2026-05-10",
                due_date: "2026-05-11",
                parent_task_id: null,
                ref_type: null,
                ref_id: null,
                status: "reported_done",
                reported_at: "2026-05-10 11:00:00",
                verified_at: null,
                verified_by: null,
                return_reason: null,
                returned_count: 0,
                version: 1,
                created_at: "2026-05-10 08:00:00",
              },
            ],
            requests: [],
            to_decide: [
              {
                id: 71,
                request_no: "WR-0071",
                type: "manpower",
                type_label: "Extra hands",
                title: "Need 1 helper for dispatch",
                reason: "Peak order volume",
                impact: null,
                task_id: null,
                raised_by_staff_id: 5,
                raised_by_name: "Selvam",
                decision_staff_id: 2,
                decision_name: "Ravi",
                escalated: false,
                required_by: "2026-05-11",
                status: "pending",
                decision_note: null,
                decided_by: null,
                decided_at: null,
                actions_taken: null,
                resolved_at: null,
                created_at: "2026-05-10 09:00:00",
              },
            ],
          },
        });
      }
      if (url === "/tasks/61") {
        return Promise.resolve({
          data: {
            id: 61,
            task_no: "TK-0061",
            title: "Arrange uniform racks",
            expected_result: "All sizes sorted",
            department: "sales",
            head_staff_id: 1,
            worker_staff_id: 2,
            worker_name: "Ravi",
            reviewer_staff_id: 1,
            reviewer_name: "Karthi",
            priority: "high",
            start_date: "2026-05-10",
            due_date: "2026-05-12",
            parent_task_id: null,
            ref_type: null,
            ref_id: null,
            status: "in_progress",
            reported_at: null,
            verified_at: null,
            verified_by: null,
            return_reason: null,
            returned_count: 0,
            version: 1,
            created_at: "2026-05-10 08:00:00",
            helpers: [],
            subtasks: [
              {
                id: 611,
                task_no: "TK-0611",
                title: "Label size 32 shelf",
                expected_result: null,
                department: "sales",
                head_staff_id: 1,
                worker_staff_id: 2,
                worker_name: "Ravi",
                reviewer_staff_id: 1,
                reviewer_name: "Karthi",
                priority: "normal",
                start_date: null,
                due_date: null,
                parent_task_id: 61,
                ref_type: null,
                ref_id: null,
                status: "pending",
                reported_at: null,
                verified_at: null,
                verified_by: null,
                return_reason: null,
                returned_count: 0,
                version: 1,
                created_at: "2026-05-10 08:00:00",
              },
            ],
            updates: [],
            requests: [],
            parent: null,
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    const { container } = render(
      <MemoryRouter initialEntries={["/staff-app/tasks?run=301"]}>
        <StaffTasks />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Opening Counter/i)).toBeInTheDocument();
    });
    // ?run=301 highlights the targeted checklist run
    expect(container.querySelector('[data-focused-run="true"]')).not.toBeNull();
    // Desktop kick-out removed
    expect(screen.queryByText(/Open Tasks hub to review/i)).not.toBeInTheDocument();

    // Mobile task detail sheet shows subtasks
    fireEvent.click(screen.getByRole("button", { name: /Details & subtasks/i }));
    await waitFor(() => {
      expect(screen.getByText(/Label size 32 shelf/i)).toBeInTheDocument();
    });
    fireEvent.keyDown(document, { key: "Escape" });

    // Switch to To verify tab -> renders tasks to check & work requests to decide in-app
    fireEvent.click(screen.getByRole("tab", { name: /To verify/i }));
    await waitFor(() => {
      expect(screen.getByText(/Pack St. Mary's cartons/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Need 1 helper for dispatch/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Approve/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Escalate to Owner/i })).toBeInTheDocument();
  });

  it("renders all StaffToday stats without .slice(0,3) truncation and shows Needs attention alerts", async () => {
    getMock.mockImplementation((url: string) => {
      if (url === "/checklists/today") {
        return Promise.resolve({
          data: {
            date: "2026-05-10",
            is_today: true,
            me: { id: 2, code: "ST-2", name: "Ravi", role_title: "Agent", department: "marketing", location_id: 1, location_name: "Karur Shop", supervisor_id: null, supervisor_name: null },
            mine: [],
            board: [],
            to_verify: [],
            summary: { counts: { total: 0, pending: 0, in_progress: 0, done: 0, verified: 0, returned: 0, missed: 0 }, to_verify: 2 },
          },
        });
      }
      if (url === "/my-work") {
        return Promise.resolve({
          data: {
            me: { id: 2, name: "Ravi", department: "marketing" },
            checklists: [],
            tasks: [{ id: 1, task_no: "TK-1", title: "Follow up", status: "pending", priority: "normal", worker_staff_id: 2, worker_name: "Ravi", head_staff_id: null, reviewer_staff_id: null, reviewer_name: null, department: "marketing", expected_result: null, start_date: null, due_date: null, parent_task_id: null, ref_type: null, ref_id: null, reported_at: null, verified_at: null, verified_by: null, return_reason: null, returned_count: 0, version: 1, created_at: "2026-05-10 08:00:00" }],
            to_check: [],
            requests: [],
            to_decide: [],
          },
        });
      }
      if (url === "/field/me") {
        return Promise.resolve({
          data: {
            me: { id: 2, name: "Ravi", role_title: "Agent" },
            trip: null,
            visits: [],
            today: { km: 24.5, visits: 3, trips: 1 },
            month: { km: 120, visits: 15, days: 5 },
          },
        });
      }
      if (url === "/notifications") {
        return Promise.resolve({
          data: [
            { key: "sample_kits:overdue", type: "warning", title: "Sample kits overdue", message: "1 sample kit past return date", link: "/teams/sample-kits?status=out", read: false },
          ],
        });
      }
      return Promise.resolve({ data: [] });
    });

    render(
      <MemoryRouter>
        <StaffToday />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Needs attention/i)).toBeInTheDocument();
    });
    // All 5 stats visible (none truncated by .slice(0,3))
    expect(screen.getByText(/^Checklists today$/i)).toBeInTheDocument();
    expect(screen.getByText(/^Assigned tasks$/i)).toBeInTheDocument();
    expect(screen.getByText(/^Today's km$/i)).toBeInTheDocument();
    expect(screen.getByText(/^Client visits$/i)).toBeInTheDocument();
    expect(screen.getByText(/^To verify$/i)).toBeInTheDocument();
    // Needs attention card renders the scoped alert
    expect(screen.getByText(/Sample kits overdue/i)).toBeInTheDocument();
  });

  it("QA2-D10: ReturnKitDialog blocks incomplete reconciliation when a line has unaccounted pieces", async () => {
    render(
      <MemoryRouter>
        <ReturnKitDialog
          onClose={() => undefined}
          onSaved={() => undefined}
          kit={{
            id: 41,
            kit_no: "SKT-00041",
            name: "Two Line Kit",
            location_id: 5,
            location_name: "Karur Samples",
            location_code: "KRR-SMP",
            custodian_staff_id: 2,
            custodian_name: "Ravi",
            current_school_id: null,
            current_school_name: null,
            current_lead_id: null,
            current_lead_name: null,
            current_opportunity_id: null,
            current_opp_no: null,
            current_visit_id: null,
            status: "out",
            issued_at: "2026-05-01 10:00:00",
            expected_return_date: "2026-05-05",
            returned_at: null,
            overdue_return: false,
            all_ready: true,
            item_count: 2,
            total_qty: 2,
            kept_qty: 0,
            written_off_qty: 0,
            pending_approvals: 0,
            notes: null,
            version: 1,
            created_at: "2026-05-01 09:00:00",
            items: [
              {
                id: 101, kit_id: 41, variant_id: 12, dev_version_id: null,
                item_name: "Shirt", variant_sku: "SH-30", size: "30", colour: null,
                description: "Shirt 30 A", qty: 1, kept_qty: 0, written_off_qty: 0, remaining_qty: 1,
                pending_write_off_qty: 0, is_ready: true, ready_note: null, checked_by_name: null, checked_at: null,
                version_no: null, version_label: null, dev_no: null, dev_title: null,
              },
              {
                id: 102, kit_id: 41, variant_id: 12, dev_version_id: null,
                item_name: "Shirt", variant_sku: "SH-30", size: "30", colour: null,
                description: "Shirt 30 B", qty: 1, kept_qty: 0, written_off_qty: 0, remaining_qty: 1,
                pending_write_off_qty: 0, is_ready: true, ready_note: null, checked_by_name: null, checked_at: null,
                version_no: null, version_label: null, dev_no: null, dev_title: null,
              },
            ],
            moves: [],
            tasks: [],
          }}
        />
      </MemoryRouter>,
    );

    const confirmBtn = screen.getByRole("button", { name: /Confirm return/i });
    expect(confirmBtn).toBeEnabled();

    const lineBInput = screen.getByLabelText("Returned qty for Shirt 30 B");
    fireEvent.change(lineBInput, { target: { value: "0" } });

    expect(screen.getByText(/1 still to explain/i)).toBeInTheDocument();
    expect(screen.getByText(/Explain every piece in each row/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Confirm return/i })).toBeDisabled();
    expect(postMock).not.toHaveBeenCalled();
  });

  it("OA-4: KitDrawer allows owner write-off self-approval while keeping non-owner buttons disabled", async () => {
    const kitData = {
      id: 41, kit_no: "SK-0041", name: "Blazer Demo Kit", location_id: 5, location_name: "Karur Samples",
      location_code: "KRR-SMP", custodian_staff_id: 2, custodian_name: "Ravi", current_school_id: null,
      current_school_name: null, current_lead_id: null, current_lead_name: null, current_opportunity_id: null,
      current_opp_no: null, current_visit_id: null, status: "out", issued_at: "2026-05-01 10:00:00",
      expected_return_date: null, returned_at: null, overdue_return: false, all_ready: true,
      item_count: 1, total_qty: 4, kept_qty: 0, written_off_qty: 0, pending_approvals: 1, notes: null,
      version: 1, created_at: "2026-05-01 09:00:00",
      items: [], tasks: [],
      moves: [{
        id: 88, kit_id: 41, move_type: "written_off", approval_status: "pending_approval",
        requested_by: 1, requested_by_name: "User 1", item_name: "Navy Blazer", sku: "BLZ-32", size: "32",
        qty: 1, reason: "Damaged", moved_at: "2026-05-02 10:00:00", created_at: "2026-05-02 10:00:00",
      }],
    };
    getMock.mockImplementation((url: string) => Promise.resolve({ data: url === "/sample-kits/41" ? kitData : [] }));

    const first = render(<MemoryRouter><KitDrawer id={41} onClose={() => undefined} onChanged={() => undefined} /></MemoryRouter>);
    expect(await screen.findByRole("button", { name: /^Approve$/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: /^Reject$/ })).toBeEnabled();
    first.unmount();

    authState.role = "store_manager";
    authState.user = { ...authState.user, role: "store_manager" };
    render(<MemoryRouter><KitDrawer id={41} onClose={() => undefined} onChanged={() => undefined} /></MemoryRouter>);
    const approveBtn2 = await screen.findByRole("button", { name: /^Approve$/ });
    expect(approveBtn2).toBeDisabled();
    expect(approveBtn2).toHaveAttribute("title", expect.stringMatching(/Two-person rule/));
  });

  it("OA-4: CampaignDrawer enables Approve/Reject on owner's own campaign and disables them for non-owner", async () => {
    const campData = {
      id: 7, campaign_no: "CMP-0007", name: "Owner Self Camp", channel: "whatsapp", status: "pending_approval",
      template_body: "Hello {name}", template_name: "camp_tpl", filters: {}, matched_count: 10, eligible_count: 8,
      skipped_no_consent: 2, skipped_duplicate: 0, queued_count: 0, sent_count: 0, delivered_count: 0, failed_count: 0,
      submitted_at: "2026-05-01 11:00:00", approved_at: null, approved_by_name: null, sent_at: null,
      created_by: 1, created_by_name: "Karthi Owner", created_at: "2026-05-01 10:00:00", version: 1,
    };
    getMock.mockImplementation((url: string) => {
      if (url === "/campaigns/7") return Promise.resolve({ data: campData });
      if (url === "/campaigns/7/preview") return Promise.resolve({ data: { summary: { matched: 10, eligible: 8, skipped_no_consent: 2, skipped_duplicate: 0 }, recipients: [] } });
      return Promise.resolve({ data: [] });
    });

    const first = render(<MemoryRouter><CampaignDrawer id={7} onClose={() => undefined} onChanged={() => undefined} onEdit={() => undefined} /></MemoryRouter>);
    expect(await screen.findByRole("button", { name: /^Approve$/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /Reject \/ Send back/i })).toBeEnabled();
    expect(screen.queryByText(/Two-person control: you created this campaign/)).toBeNull();
    first.unmount();

    authState.role = "store_manager";
    authState.user = { ...authState.user, role: "store_manager" };
    render(<MemoryRouter><CampaignDrawer id={7} onClose={() => undefined} onChanged={() => undefined} onEdit={() => undefined} /></MemoryRouter>);
    expect(await screen.findByRole("button", { name: /^Approve$/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Reject \/ Send back/i })).toBeDisabled();
    expect(screen.getByText(/Two-person control: you created this campaign/)).toBeInTheDocument();
  });
});
