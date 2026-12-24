import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";

/** The sidebar opens 15rem wide the first time (02.10.2026: 16rem was too wide, 14.5rem cut "Materials per garment"). */

const width = (container: HTMLElement) => (container.firstElementChild as HTMLElement).style.getPropertyValue("--sidebar-width");

describe("SidebarProvider width", () => {
  it("opens at 15rem the first time", () => {
    const { container } = render(<SidebarProvider><p>page</p></SidebarProvider>);
    expect(width(container)).toBe("15rem");
  });

  it("keeps a width dragged by hand", () => {
    localStorage.setItem("sidebar:width", "19rem");
    const { container } = render(<SidebarProvider><p>page</p></SidebarProvider>);
    expect(width(container)).toBe("19rem");
  });
});
