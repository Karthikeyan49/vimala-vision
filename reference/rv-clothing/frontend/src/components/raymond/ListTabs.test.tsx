import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ListTabs } from "./ListTabs";

describe("ListTabs", () => {
  it("renders group captions, divider between clusters, and danger badges", () => {
    const onChange = vi.fn();
    const { container } = render(
      <ListTabs
        ariaLabel="Stock category"
        value=""
        onValueChange={onChange}
        tabs={[
          { value: "", label: "All stock", count: 42, group: "Stock" },
          { value: "fabric", label: "Fabric (m)", count: 8, group: "Stock" },
          { value: "replenish", label: "Needs replenishing", count: 5, group: "Stock", badgeTone: "danger" },
          { value: "movements", label: "Movements", group: "Activity" },
          { value: "adjustments", label: "Adjustments & counts", group: "Activity" },
        ]}
      />,
    );

    const groups = container.querySelectorAll("[data-list-tab-group]");
    expect(groups).toHaveLength(2);
    expect(groups[0].getAttribute("data-list-tab-group")).toBe("Stock");
    expect(groups[1].getAttribute("data-list-tab-group")).toBe("Activity");
    expect(groups[1].className).toContain("border-l-4");

    const captions = [...container.querySelectorAll("[data-list-tab-group-label]")].map((el) => el.textContent);
    expect(captions).toEqual(["Stock", "Activity"]);

    const dangerBadge = screen.getByRole("tab", { name: /Needs replenishing/ }).querySelector("[data-list-tab-count]");
    expect(dangerBadge?.getAttribute("data-tone")).toBe("danger");
    expect(dangerBadge?.textContent).toBe("5");

    fireEvent.click(screen.getByRole("tab", { name: "Movements" }));
    expect(onChange).toHaveBeenCalledWith("movements");
  });

  it("keeps flat ungrouped layout when no tab defines a group", () => {
    const { container } = render(
      <ListTabs
        ariaLabel="Simple"
        value="a"
        onValueChange={() => {}}
        tabs={[
          { value: "a", label: "Alpha", count: 2 },
          { value: "b", label: "Beta" },
        ]}
      />,
    );
    expect(container.querySelectorAll("[data-list-tab-group]")).toHaveLength(0);
    expect(screen.getByRole("tablist", { name: "Simple" }).getAttribute("data-grouped")).toBeNull();
  });
});
