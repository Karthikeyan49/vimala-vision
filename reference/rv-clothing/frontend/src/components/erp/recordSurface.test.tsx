import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { RecordDrawer } from "./RecordDrawer";
import { RecordRoute } from "./recordSurface";

/** A record opened from a list is a full page by default (UI guide §3, owner 15 Nov 2026); the drawer is the exception. */
const record = (
  <RecordDrawer open onOpenChange={() => undefined} title="REQ-00007" badge={<span>Approved</span>} subtitle="for Karur Warehouse" actions={<button type="button">Create PO</button>}>
    <p>Items table</p>
  </RecordDrawer>
);

describe("RecordDrawer", () => {
  it("draws itself as a full page under RecordRoute: back link, title, status, buttons, body — and no side sheet", () => {
    render(<MemoryRouter><RecordRoute backTo="/purchase/requisitions" backLabel="Requisitions" code="PU-03">{record}</RecordRoute></MemoryRouter>);
    expect(screen.getByRole("heading", { level: 1, name: "REQ-00007" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Requisitions/ })).toHaveAttribute("href", "/purchase/requisitions");
    expect(screen.getByText("Approved")).toBeInTheDocument();
    expect(screen.getByTitle("Screen PU-03")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create PO" })).toBeInTheDocument();
    expect(screen.getByText("Items table")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is the right-side drawer anywhere else", () => {
    render(<MemoryRouter>{record}</MemoryRouter>);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Items table")).toBeInTheDocument();
  });

  it("shows a drawer opened from inside the page as a drawer again, not a page inside the page", () => {
    render(
      <MemoryRouter>
        <RecordRoute backTo="/x" backLabel="Back">
          <RecordDrawer open onOpenChange={() => undefined} title="Outer">
            <RecordDrawer open onOpenChange={() => undefined} title="Inner">inner body</RecordDrawer>
          </RecordDrawer>
        </RecordRoute>
      </MemoryRouter>,
    );
    // The open sheet hides the page behind it from the accessibility tree, hence hidden: true for the page's own title.
    expect(screen.getByRole("heading", { level: 1, name: "Outer", hidden: true })).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1, hidden: true })).toHaveLength(1);
  });
});
