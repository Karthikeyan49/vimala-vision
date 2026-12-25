// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/client";
import { FormDialog } from "./FormDialog";
import { FormPage } from "./FormPage";

afterEach(cleanup);
/** Fails with each of these in turn, then works. Remembers the key of every try. */
const saver = (...fails: unknown[]) => { const keys: string[] = []; return { keys, save: vi.fn(async ({ idempotencyKey }: { idempotencyKey: string }) => { keys.push(idempotencyKey); const f = fails.shift(); if (f) throw f; return { message: "" }; }) }; };
const press = async (n: number, save: ReturnType<typeof vi.fn>) => { fireEvent.click(await screen.findByRole("button", { name: "Save it" })); await waitFor(() => expect(save).toHaveBeenCalledTimes(n)); await waitFor(() => expect(screen.queryByRole("button", { name: "Save it" })?.hasAttribute("disabled") ?? false).toBe(false)); };

describe.each([
  ["popup", (save: never) => <FormDialog open onOpenChange={() => undefined} title="T" submitLabel="Save it" onSubmit={save}><input aria-label="Name" /></FormDialog>],
  ["page", (save: never) => <FormPage title="T" backTo="/" backLabel="Back" submitLabel="Save it" onCancel={() => undefined} onSubmit={save}><input aria-label="Name" /></FormPage>],
] as const)("the key of a save, in a %s", (_n, form) => {
  it("is new after the server said no, so a corrected form is really saved", async () => {
    const { keys, save } = saver(new ApiError("Name is needed", 422, null));
    render(<MemoryRouter>{form(save as never)}</MemoryRouter>);
    await press(1, save); expect(await screen.findByText("Name is needed")).toBeTruthy();
    await press(2, save); expect(keys[1]).not.toBe(keys[0]);
  });
  it("stays the same after a lost connection, so nothing is saved twice", async () => {
    const { keys, save } = saver(new TypeError("Failed to fetch"));
    render(<MemoryRouter>{form(save as never)}</MemoryRouter>);
    await press(1, save); await press(2, save); expect(keys[1]).toBe(keys[0]);
  });
});
