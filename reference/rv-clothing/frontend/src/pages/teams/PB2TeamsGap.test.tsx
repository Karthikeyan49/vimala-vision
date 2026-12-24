import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RequestDialog } from "./Leave";
import { blankQuoteForm, canConvertLead, LogContactAttemptDialog, QuotationDialog, QuotationDrawer, type QuoteForm } from "./Leads";
import Attendance, { PersonMonth } from "./Attendance";
import FieldTripDetailPage from "./FieldTripDetailPage";
import { CheckInCard, MyHr } from "./StaffHr";
import StaffLeads from "./StaffLeads";
import StaffMe from "./StaffMe";

const getMock = vi.fn();
const postMock = vi.fn();
const putMock = vi.fn();

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: 1, name: "Karthi", role: "owner", email: "owner@rv.in" },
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
  listFetcher: () => vi.fn(),
}));

describe("PB2 CRM, Field, Leave & Attendance gap fixes", () => {
  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
    putMock.mockReset();
  });

  it("renders Leave AskDialog preview balance.after as a number instead of [object Object]", async () => {
    getMock.mockImplementation((url: string) => {
      if (url === "/leave/types") {
        return Promise.resolve({
          data: [{ id: 1, code: "CL", name: "Casual Leave", annual_quota: 12, paid: true, carry_forward: false, is_active: true }],
        });
      }
      if (url === "/staff/options") {
        return Promise.resolve({
          data: [{ id: 10, code: "ST-10", name: "Muthu", role_title: "Cutter", department: "production", location_id: 1, user_id: 2 }],
        });
      }
      if (url === "/leave/preview") {
        return Promise.resolve({
          data: {
            ok: true,
            message: null,
            error_field: null,
            days: 2,
            dates: ["2026-06-10", "2026-06-11"],
            skipped: [],
            balance: { year: 2026, left: 10, after: 8, quota: 12 },
            insufficient: false,
            lop_type_id: null,
          },
        });
      }
      return Promise.resolve({ data: null });
    });

    render(
      <MemoryRouter>
        <RequestDialog
          self
          initial={{
            id: 1,
            req_no: "LV-001",
            staff_id: 10,
            leave_type_id: 1,
            type_code: "CL",
            type_name: "Casual Leave",
            paid: true,
            from_date: "2026-06-10",
            to_date: "2026-06-11",
            half_day: false,
            days: 2,
            reason: "Family",
            status: "pending_approval",
            created_at: "2026-06-01 10:00:00",
          }}
          onClose={() => undefined}
          onDone={() => undefined}
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/8 left after this/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/\[object Object\]/i)).not.toBeInTheDocument();
  });

  it("allows converting leads from visited, quoted, negotiation and won when party_id is null", () => {
    expect(canConvertLead({ stage: "new", party_id: null })).toBe(false);
    expect(canConvertLead({ stage: "contacted", party_id: null })).toBe(false);
    expect(canConvertLead({ stage: "visited", party_id: null })).toBe(true);
    expect(canConvertLead({ stage: "quoted", party_id: null })).toBe(true);
    expect(canConvertLead({ stage: "negotiation", party_id: null })).toBe(true);
    expect(canConvertLead({ stage: "won", party_id: null })).toBe(true);
    expect(canConvertLead({ stage: "won", party_id: 42 })).toBe(false);
  });

  it("renders revision, Create Sales Order and Create School Agreement actions on sent school quotations", async () => {
    getMock.mockImplementation((url: string) => {
      if (url === "/quotations/55") {
        return Promise.resolve({
          data: {
            id: 55,
            quote_no: "QT-0055",
            revision_no: 2,
            parent_quotation_id: 50,
            parent_quote_no: "QT-0050",
            lead_id: 12,
            lead_org_type: "school",
            school_id: 7,
            party_id: 99,
            opportunity_id: 15,
            opp_no: "OPP-0015",
            opp_season: "2026-27",
            quote_date: "2026-05-01",
            valid_until: "2026-05-31",
            status: "sent",
            subtotal: 10000,
            tax: 500,
            total: 10500,
            terms: "50% advance",
            notes: null,
            version: 1,
            lead_no: "LD-0012",
            lead_name: "Bharani Vidyalaya",
            party_name: "Bharani Vidyalaya",
            customer_name: "Bharani Vidyalaya",
            customer_contact: "Principal",
            customer_phone: "9876543210",
            customer_address: null,
            customer_city: "Karur",
            party_gstin: null,
            created_by_name: "Karthi",
            expired: false,
            lines: [{ id: 1, variant_id: 1, item_id: 1, description: "Shirt 32", uom: "pc", qty: 20, rate: 525, tax_rate: 5, amount: 10500 }],
            revisions: [
              { id: 50, quote_no: "QT-0050", revision_no: 1, status: "declined", total: 11000, quote_date: "2026-04-28" },
              { id: 55, quote_no: "QT-0055", revision_no: 2, status: "sent", total: 10500, quote_date: "2026-05-01" },
            ],
          },
        });
      }
      return Promise.resolve({ data: null });
    });

    render(
      <MemoryRouter>
        <QuotationDrawer id={55} onClose={() => undefined} onChanged={() => undefined} onEdit={() => undefined} onOpenOpp={() => undefined} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      if (screen.queryByRole("button", { name: "More actions" })) fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.getByText(/Create revised quotation/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Create Sales Order/i)).toBeInTheDocument();
    expect(screen.getByText(/Create School Agreement/i)).toBeInTheDocument();
  });

  it("renders full trip metadata, supervisor actions and expense link on FieldTripDetailPage", async () => {
    getMock.mockImplementation((url: string) => {
      if (url === "/field/trips/9") {
        return Promise.resolve({
          data: {
            id: 9,
            staff_id: 4,
            staff_name: "Senthil",
            staff_code: "ST-004",
            staff_role_title: "Field Executive",
            trip_date: "2026-05-12",
            start_at: "2026-05-12 09:15:00",
            start_km: 12000,
            start_lat: 10.96,
            start_lng: 78.07,
            end_at: "2026-05-12 18:10:00",
            end_km: 12045,
            end_lat: 10.98,
            end_lng: 78.09,
            total_km: 45,
            gps_km: 38.2,
            vehicle: "Two-wheeler",
            purpose: "Karur schools",
            status: "closed",
            can_edit: false,
            can_supervise: true,
            travel_rates: { two_wheeler: 4, car: 10 },
            visits: [
              {
                id: 101,
                visited_at: "2026-05-12 11:00:00",
                place_name: "Cheran School",
                lead_id: 77,
                lead_no: "LD-0077",
                opportunity_id: 88,
                opp_no: "OPP-0088",
                opp_season: "2026-27",
                purpose: "Show samples",
                outcome: "Asked for quote",
                next_followup: "2026-05-15",
                notes: "Meet principal",
                lat: 10.97,
                lng: 78.08,
              },
            ],
          },
        });
      }
      return Promise.resolve({ data: null });
    });

    render(
      <MemoryRouter initialEntries={["/teams/field/trips/9"]}>
        <Routes>
          <Route path="/teams/field/trips/:id" element={<FieldTripDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Amend odometer/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Record travel expense/i)).toBeInTheDocument();
    expect(screen.getByText("LD-0077")).toBeInTheDocument();
    expect(screen.getByText(/OPP-0088/)).toBeInTheDocument();
  });

  it("displays assigned shift and links to /staff-app/leave/new in StaffHr", async () => {
    getMock.mockImplementation((url: string) => {
      if (url === "/attendance/me") {
        return Promise.resolve({
          data: {
            me: { id: 4, code: "ST-004", name: "Senthil", role_title: "Tailor", location_name: "Karur", shift_hours: 8 },
            state: "in",
            today: { date: "2026-05-12", status: "present", code: "P", record_id: 321, check_in_at: "2026-05-12 09:00:00", check_out_at: null, open_since: "2026-05-12 09:00:00", open_date: "2026-05-12", late_minutes: 0, worked_minutes: 120, leave_code: null },
            shift: { id: 2, name: "Morning Shift", start_time: "09:00", end_time: "18:00", grace_minutes: 10 },
            month: { month: "2026-05", days: [], totals: { present: 10, half_day: 0, absent: 0, leave: 1, late: 0, not_marked: 0 } },
            rules: { work_start_time: "09:30", late_after_minutes: 10, weekly_off_name: "Sunday" },
          },
        });
      }
      if (url === "/leave/me") {
        return Promise.resolve({
          data: { me: { id: 4 }, year: 2026, balances: [], requests: [], holidays: [] },
        });
      }
      if (url === "/payroll/my") {
        return Promise.resolve({
          data: [],
        });
      }
      return Promise.resolve({ data: null });
    });

    render(
      <MemoryRouter initialEntries={["/staff-app/hr"]}>
        <CheckInCard />
        <MyHr />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Morning Shift/i)).toBeInTheDocument();
    });
    const leaveLink = screen.getByRole("link", { name: /Ask for leave/i });
    expect(leaveLink).toHaveAttribute("href", "/staff-app/leave/new");
  });

  it("fetches read-only /attendance/me in StaffMe and deep-links ?lead= in StaffLeads", async () => {
    getMock.mockImplementation((url: string) => {
      if (url === "/attendance/me") {
        return Promise.resolve({
          data: {
            me: { id: 4, code: "ST-004", name: "Senthil", role_title: "Field Exec", department: "marketing", location_name: "Karur", supervisor_name: "Ravi", shift_hours: 8 },
            state: "not_in",
            today: null,
            shift: null,
            month: { month: "2026-05", days: [], totals: null },
            rules: { work_start_time: "09:30", late_after_minutes: 10, weekly_off_name: "Sunday" },
          },
        });
      }
      if (url === "/leave/me") {
        return Promise.resolve({
          data: { me: { id: 4 }, year: 2026, balances: [], requests: [], holidays: [] },
        });
      }
      if (url === "/payroll/my") {
        return Promise.resolve({
          data: [],
        });
      }
      if (url === "/leads") {
        return Promise.resolve({
          data: [
            {
              id: 77,
              lead_no: "LD-0077",
              name: "Cheran Matric School",
              org_type: "school",
              contact_person: "Correspondent",
              phone: "9876543210",
              city: "Karur",
              source: "field_visit",
              stage: "visited",
              owner_user_id: 1,
              owner_name: "Karthi",
              est_value: 250000,
              est_qty: 500,
              next_followup: "2026-05-15",
              lost_reason: null,
              notes: null,
              party_id: null,
              party_name: null,
              party_code: null,
              quote_count: 0,
              last_quote_total: null,
              last_visit_at: null,
              overdue: false,
              stage_changed_at: "2026-05-12 10:00:00",
              version: 1,
              created_at: "2026-05-10 10:00:00",
            },
          ],
        });
      }
      return Promise.resolve({ data: null });
    });

    render(
      <MemoryRouter initialEntries={["/staff-app/me"]}>
        <StaffMe />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith("/attendance/me", undefined);
    });
    expect(getMock).not.toHaveBeenCalledWith("/checklists/today", expect.anything());

    render(
      <MemoryRouter initialEntries={["/staff-app/leads?lead=77"]}>
        <StaffLeads />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Cheran Matric School \(LD-0077\)/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Convert to contact/i)).toBeInTheDocument();
  });

  it("renders check-out GPS/photo, Override leave, and OT approval sending approve:true in Attendance", async () => {
    getMock.mockImplementation((url: string) => {
      if (url === "/attendance/day") {
        return Promise.resolve({
          data: {
            date: "2026-05-12",
            is_today: false,
            weekday: "Tuesday",
            holiday: null,
            summary: { present: 1, absent: 0, half_day: 0, on_leave: 1, holiday: 0, week_off: 0, late: 0, not_in: 0, total: 2 },
            rules: { work_start_time: "09:30", late_after_minutes: 10, weekly_off_day: 0 },
            rows: [
              {
                staff_id: 10, code: "ST-010", name: "Muthu", role_title: "Tailor", department: "production",
                location_name: "Karur", shift_hours: 8, short_day: false,
                record_id: 501, date: "2026-05-12", status: "present", recorded: true,
                check_in_at: "2026-05-12 09:30:00", check_out_at: "2026-05-12 19:30:00",
                late_minutes: 0, early_minutes: 0, worked_minutes: 600, overtime_minutes: 60,
                overtime_status: "pending", can_approve_ot: true,
                source: "app", note: null, leave_code: null, leave_half: false,
                in_lat: 10.96, in_lng: 78.07, in_accuracy: 10,
                out_lat: 10.961, out_lng: 78.071,
                photo_file_id: 71, out_photo_file_id: 72,
                marked_by_name: null,
              },
              {
                staff_id: 11, code: "ST-011", name: "Kumar", role_title: "Helper", department: "production",
                location_name: "Karur", shift_hours: 8, short_day: false,
                record_id: 502, date: "2026-05-12", status: "on_leave", recorded: true,
                check_in_at: null, check_out_at: null,
                late_minutes: 0, early_minutes: 0, worked_minutes: 0, overtime_minutes: 0,
                overtime_status: "none", can_approve_ot: false,
                source: "manual", note: null, leave_code: "CL", leave_half: false,
                in_lat: null, in_lng: null, in_accuracy: null,
                out_lat: null, out_lng: null,
                photo_file_id: null, out_photo_file_id: null,
                marked_by_name: null,
              },
            ],
          },
        });
      }
      if (url === "/attendance/staff/10") {
        return Promise.resolve({
          data: {
            staff: { id: 10, name: "Muthu", code: "ST-010", location_name: "Karur", department: "production" },
            month: "2026-05",
            can_approve_ot: true,
            totals: { present: 1, half_day: 0, absent: 0, leave: 0, week_off: 0, holiday: 0, late: 0, late_minutes: 0, worked_minutes: 600, overtime_minutes: 0, pending_overtime_minutes: 60, not_marked: 0 },
            days: [
              {
                record_id: 501, date: "2026-05-12", code: "P", status: "present", recorded: true,
                check_in_at: "2026-05-12 09:30:00", check_out_at: "2026-05-12 19:30:00",
                late_minutes: 0, worked_minutes: 600, overtime_minutes: 60, overtime_status: "pending",
                can_approve_ot: true, source: "app", note: null, leave_code: null, leave_half: false,
                in_lat: 10.96, in_lng: 78.07, out_lat: 10.961, out_lng: 78.071,
              },
            ],
          },
        });
      }
      return Promise.resolve({ data: null });
    });
    postMock.mockResolvedValue({ data: { overtime_status: "approved" }, message: "Overtime approved" });

    render(
      <MemoryRouter initialEntries={["/teams/attendance"]}>
        <Attendance />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/out map/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/out photo/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Override leave/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Approve overtime for Muthu/i }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith("/attendance/records/501/overtime", { approve: true });
    });

    render(
      <MemoryRouter>
        <PersonMonth id={10} month="2026-05" onClose={() => undefined} onMonthChange={() => undefined} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^Approve$/i })).toBeInTheDocument();
    });
  });

  it("submits valid contact-attempts enums from LogContactAttemptDialog", async () => {
    postMock.mockResolvedValue({ data: { id: 1 }, message: "Call logged" });
    const onSaved = vi.fn();

    render(
      <MemoryRouter>
        <LogContactAttemptDialog
          leadId={77}
          leadName="Cheran School"
          phone="9876543210"
          onClose={() => undefined}
          onSaved={onSaved}
        />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Save contact attempt/i }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        "/contact-attempts",
        expect.objectContaining({
          ref_type: "lead",
          ref_id: 77,
          channel: "call",
          result: "answered",
          prefers: null,
        }),
      );
    });
    expect(onSaved).toHaveBeenCalled();
  });

  it("QA2-D7: QuotationDialog sends school_id and party_id on school lead price lookup", async () => {
    getMock.mockImplementation((url: string) => {
      if (url === "/variants/search") {
        return Promise.resolve({
          data: [{
            id: 201,
            variant_sku: "SHIRT-30",
            size: "30",
            colour: null,
            barcode: null,
            item_id: 20,
            sku: "SHIRT",
            name: "Uniform Shirt",
            item_type: "garment",
            uom: "pc",
            label: "Uniform Shirt · 30",
            customizable: false,
            tax_rate: 5,
            school_id: 5,
            price: { rate: 432, tax_rate: 5, tax_included: true, source: "rule", discount_cap: null },
          }],
          meta: { page: 1, total_pages: 1, total: 1, per_page: 25 },
        });
      }
      if (url === "/price-rules/preview") {
        return Promise.resolve({
          data: { variant: "SHIRT-30", price: { rate: 432, tax_rate: 5 } },
        });
      }
      return Promise.resolve({ data: [], meta: { page: 1, total_pages: 1, total: 0, per_page: 25 } });
    });

    function QuoteHarness() {
      const [form, setForm] = useState<QuoteForm | null>(() =>
        blankQuoteForm({
          id: 77,
          name: "Green Park Vidyalaya",
          org_type: "school",
          party_id: 14,
          school_id: 5,
        }),
      );
      return form ? <QuotationDialog form={form} setForm={setForm} onSaved={() => undefined} /> : null;
    }

    render(
      <MemoryRouter>
        <QuoteHarness />
      </MemoryRouter>,
    );

    const pickerTrigger = screen.getByRole("combobox", { name: /Pick item to prefill rate/i });
    fireEvent.click(pickerTrigger);

    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith(
        "/variants/search",
        expect.objectContaining({ channel: "school", school_id: 5, party_id: 14 }),
      );
    });

    fireEvent.click(await screen.findByText("Uniform Shirt · 30"));

    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith(
        "/price-rules/preview",
        expect.objectContaining({ variant_id: 201, channel: "school", school_id: 5, party_id: 14 }),
      );
    });

    expect(await screen.findByDisplayValue("432")).toBeInTheDocument();
  });
});
