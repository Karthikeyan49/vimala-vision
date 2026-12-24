import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { FormDialog } from "./FormDialog";
import { FormRoute, useFormRouteNav, useInForm } from "./formSurface";

/** Tells whether the child sits inside a form (pickers then offer "+ New …"). */
function InFormProbe() {
  return <output data-testid="in-form">{useInForm() ? "yes" : "no"}</output>;
}

/** A form written once with FormDialog, as every screen does. */
function ThingForm({ onClose, onSaved }: { onClose: () => void; onSaved: (id: number) => void }) {
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="New thing" submitLabel="Save thing" onSubmit={async () => { onSaved(42); return { message: "Saved" }; }}>
      <InFormProbe />
      {/* A pop-up opened from inside the page is a pop-up again. */}
      <FormDialog open title="New related record" onOpenChange={() => undefined} onSubmit={async () => null}><span>related</span></FormDialog>
    </FormDialog>
  );
}

function ThingPage() {
  const nav = useFormRouteNav("/things");
  return (
    <FormRoute backTo="/things" backLabel="Things" code="TH-01">
      <ThingForm onClose={nav.close} onSaved={(id) => nav.saved(id)} />
    </FormRoute>
  );
}

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

describe("where a form opens (UI guide §7)", () => {
  it("draws a screen's own form as a page under FormRoute, and returns to the list with the record open", async () => {
    render(
      <MemoryRouter initialEntries={["/things/new"]}>
        <Routes>
          <Route path="/things/new" element={<ThingPage />} />
          <Route path="/things" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    );
    // The open nested pop-up hides the page from assistive tech (a modal), hence `hidden: true` below.
    expect(screen.getByRole("heading", { level: 1, name: "New thing", hidden: true })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Things/, hidden: true })).toHaveAttribute("href", "/things");
    expect(screen.queryByText("TH-01")).toBeNull();
    expect(screen.getByTitle("Screen TH-01")).toBeInTheDocument();
    expect(screen.getByTestId("in-form")).toHaveTextContent("yes");
    // The nested form is a pop-up (role=dialog), the page itself is not.
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog")).toHaveTextContent("related");
    fireEvent.click(screen.getByRole("button", { name: /Save thing/, hidden: true }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/things?open=42"));
  });

  it("stays a pop-up anywhere else", () => {
    function Host() {
      const [open, setOpen] = useState(true);
      return open ? <ThingForm onClose={() => setOpen(false)} onSaved={() => undefined} /> : <p>closed</p>;
    }
    render(<MemoryRouter><Host /></MemoryRouter>);
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.getAllByRole("dialog").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByTestId("in-form")[0]).toHaveTextContent("yes");
  });

  it("is not inside a form in a filter bar", () => {
    render(<InFormProbe />);
    expect(screen.getByTestId("in-form")).toHaveTextContent("no");
  });
});
