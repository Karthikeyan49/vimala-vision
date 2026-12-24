// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DutyLocationTracker } from "./DutyLocationTracker";

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock("@/lib/api/admin", () => ({ api: { get, post } }));

describe("DutyLocationTracker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: vi.fn((ok: PositionCallback) =>
          ok({ coords: { latitude: 10.9601, longitude: 78.0766, accuracy: 18 } } as GeolocationPosition),
        ),
      },
    });
  });

  it("shares location and shows the duty line when checked in and setting > 0", async () => {
    get.mockResolvedValue({ data: { state: "in", location_interval_minutes: 5, last_location_at: null } });
    post.mockResolvedValue({ data: { saved: true, duplicate: false, point: { recorded_at: "2026-12-24 10:15:00" } } });

    render(<DutyLocationTracker />);

    expect(await screen.findByText("Your place is shared while you are on duty")).toBeTruthy();
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/field/locations", { lat: 10.9601, lng: 78.0766, accuracy: 18 }),
    );
  });

  it("sends nothing when checked out or on leave or setting is 0", async () => {
    get.mockResolvedValue({ data: { state: "out", location_interval_minutes: 5, last_location_at: null } });
    const { rerender } = render(<DutyLocationTracker />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(post).not.toHaveBeenCalled();
    expect(screen.queryByText("Your place is shared while you are on duty")).toBeNull();

    get.mockResolvedValue({ data: { state: "leave", location_interval_minutes: 5, last_location_at: null } });
    rerender(<DutyLocationTracker />);
    expect(post).not.toHaveBeenCalled();
  });
});
