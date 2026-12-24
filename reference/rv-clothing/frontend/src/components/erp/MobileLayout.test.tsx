import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { Screen } from "./Screen";
import { PageHead } from "./PageHead";
import { Panel } from "./Panel";
import { RecordListPage } from "../RecordListPage";

describe("Mobile action bar wrapping (Part 2 X6 / D-21)", () => {
  it("allows Screen header actions to shrink and wrap on 390px viewports", () => {
    render(
      <Screen
        code="IN-01"
        title="Stock overview"
        description="Stock across locations"
        actions={
          <>
            <button type="button">Adjustment</button>
            <button type="button">Transfer</button>
            <button type="button">Attach</button>
          </>
        }
      >
        <div>Body</div>
      </Screen>,
    );

    const transfer = screen.getByRole("button", { name: "Transfer" });
    const actionsRow = transfer.parentElement!;
    expect(actionsRow.className).toContain("flex-wrap");
    expect(actionsRow.className).toContain("max-w-full");
    expect(actionsRow.className).toContain("min-w-0");
    expect(actionsRow.className).not.toContain("shrink-0");
  });

  it("allows Panel and record header actions to shrink and wrap", () => {
    render(
      <div>
        <MemoryRouter><PageHead kind="record" title="PO-00001" actions={<button type="button">Attach</button>} /></MemoryRouter>
        <Panel title="Lines" action={<button type="button">Export</button>}>
          <div>Rows</div>
        </Panel>
      </div>,
    );

    const attachRow = screen.getByRole("button", { name: "Attach" }).parentElement!;
    expect(attachRow.className).toContain("flex-wrap");
    expect(attachRow.className).toContain("max-w-full");
    expect(attachRow.className).not.toContain("shrink-0");

    const exportRow = screen.getByRole("button", { name: "Export" }).parentElement!;
    expect(exportRow.className).toContain("flex-wrap");
    expect(exportRow.className).toContain("max-w-full");
    expect(exportRow.className).not.toContain("shrink-0");
  });

  it("sets min-w-0 on RecordListPage root container", () => {
    const { container } = render(
      <RecordListPage>
        <div>Content</div>
      </RecordListPage>,
    );
    expect((container.firstElementChild as HTMLElement).className).toContain("min-w-0");
  });
});
