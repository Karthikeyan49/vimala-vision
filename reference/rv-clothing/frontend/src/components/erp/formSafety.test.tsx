import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { createMemoryRouter, Link, RouterProvider, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UnsavedChangesGuard, useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { ApiError } from "@/lib/api/client";
import { DialogHost } from "./DialogHost";
import { FormDialog } from "./FormDialog";
import { FormPage } from "./FormPage";
import { settleDialog } from "@/lib/confirm";

afterEach(() => settleDialog(null));

function Page({ save = vi.fn(async () => null), explicit }: { save?: () => Promise<unknown>; explicit?: boolean }) {
  const navigate = useNavigate();
  return <><UnsavedChangesGuard /><DialogHost /><Link to="/other">Sidebar</Link><Link to="/login">Forced logout</Link>
    <FormPage title="New record" backTo="/other" backLabel="Records" dirty={explicit} onCancel={() => navigate("/other")}
      onSubmit={async () => { const result = await save(); navigate("/other"); return result; }}>
      <input aria-label="Name" /><input aria-label="Picker search" data-no-dirty />
      <button type="reset">Reset form</button>
    </FormPage></>;
}
function page(props = {}) {
  const router = createMemoryRouter([{ path: "/new", element: <Page {...props} /> }, { path: "/other", element: <p>Other page</p> }, { path: "/login", element: <p>Login</p> }], { initialEntries: ["/new"] });
  render(<RouterProvider router={router} />);
  return router;
}

describe("page draft protection", () => {
  it("blocks sidebar navigation; safe action keeps the draft; discard reaches the destination", async () => {
    page();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Unsaved" } });
    fireEvent.click(screen.getByText("Sidebar"));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("Discard what you entered?");
    expect(screen.getByRole("button", { name: "Keep editing" })).toHaveFocus();
    fireEvent.click(screen.getByText("Keep editing"));
    expect(screen.getByLabelText("Name")).toHaveValue("Unsaved");
    fireEvent.click(screen.getByText("Sidebar"));
    fireEvent.click(await screen.findByText("Discard changes"));
    expect(await screen.findByText("Other page")).toBeInTheDocument();
  });
  it("leaves a clean page without a question", async () => {
    page(); fireEvent.click(screen.getByText("Sidebar"));
    expect(await screen.findByText("Other page")).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  it("protects reload and clears the touched fallback on reset", async () => {
    page();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Draft" } });
    const unloading = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(unloading);
    expect(unloading.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByText("Reset form"));
    fireEvent.click(screen.getByText("Sidebar"));
    expect(await screen.findByText("Other page")).toBeInTheDocument(); expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  it("ignores picker search and honours an explicit clean signal", async () => {
    page({ explicit: false });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "undone" } });
    fireEvent.change(screen.getByLabelText("Picker search"), { target: { value: "query" } });
    fireEvent.click(screen.getByText("Sidebar"));
    expect(await screen.findByText("Other page")).toBeInTheDocument();
  });
  it("saves and navigates inside the callback without a discard dialog", async () => {
    page(); fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Saved" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Other page")).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  it("retains protection after a failed save", async () => {
    page({ save: vi.fn(async () => { throw new Error("Failed"); }) });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Sidebar"));
    expect(await screen.findByText("Discard changes")).toBeInTheDocument();
  });
  it("guards Cancel exactly once and lets forced logout through", async () => {
    page(); fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByText("Keep editing"));
    fireEvent.click(screen.getByText("Forced logout"));
    expect(await screen.findByText("Login")).toBeInTheDocument();
  });
  it("guards Back and query-only deep links", async () => {
    const router = page();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Draft" } });
    await act(async () => { void router.navigate("/new?open=42"); });
    fireEvent.click(await screen.findByText("Keep editing"));
    expect(router.state.location.search).toBe("");
    await act(async () => { void router.navigate("/other"); });
    fireEvent.click(await screen.findByText("Discard changes"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/other"));
    await act(async () => { await router.navigate(-1); });
    expect(await screen.findByLabelText("Name")).toBeInTheDocument();
  });
});

function Popup({ submit = vi.fn(async () => null), confirmation = false, nested = false }: { submit?: (ctx: { idempotencyKey: string; confirmed: boolean }) => Promise<unknown>; confirmation?: boolean; nested?: boolean }) {
  const [open, setOpen] = useState(true);
  const [child, setChild] = useState(false);
  return <><DialogHost />{open ? <FormDialog open onOpenChange={setOpen} title="Edit record" onSubmit={submit}
    confirmSubmit={confirmation ? { title: "Post record?", body: "This posts the record.", confirmLabel: "Post" } : false}>
    <input aria-label="Value" />
    {nested && <><button type="button" onClick={() => setChild(true)}>New related</button>{child && <FormDialog open onOpenChange={setChild} title="Related" onSubmit={async () => null}><input aria-label="Related value" /></FormDialog>}</>}
  </FormDialog> : <p>Closed</p>}</>;
}
describe("popup draft and submit protection", () => {
  it("closes an untouched popup immediately", async () => {
    render(<Popup />); fireEvent.click(screen.getByText("Cancel"));
    expect(await screen.findByText("Closed")).toBeInTheDocument();
  });
  it.each(["Cancel", "Escape", "Close", "backdrop"])("asks before %s; Keep editing preserves input and Discard closes", async (exit) => {
    render(<Popup />);
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "Draft" } });
    const leave = async () => {
      if (exit === "Escape") fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      else if (exit === "backdrop") await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        fireEvent.pointerDown(document.body, { button: 0, ctrlKey: false, pointerType: "mouse" });
      });
      else fireEvent.click(screen.getByRole("button", { name: exit }));
    };
    await leave();
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("not saved");
    expect(screen.getByText("Keep editing")).toHaveFocus();
    await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }); });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByLabelText("Value")).toHaveValue("Draft");
    await leave(); fireEvent.click(await screen.findByText("Discard changes"));
    expect(await screen.findByText("Closed")).toBeInTheDocument();
  });
  it("saves a typed popup without asking to discard", async () => {
    const submit = vi.fn(async () => null); render(<Popup submit={submit} />);
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "Saved" } });
    fireEvent.click(screen.getByText("Save"));
    expect(await screen.findByText("Closed")).toBeInTheDocument(); expect(submit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  it("confirmSubmit cancels safely, then submits once with the same opening's key", async () => {
    const submit = vi.fn(async (_ctx: { idempotencyKey: string; confirmed: boolean }) => { throw new Error("Retry"); }); render(<Popup submit={submit} confirmation />);
    fireEvent.click(screen.getByText("Save"));
    const first = await screen.findByRole("alertdialog");
    await act(async () => { fireEvent.click(within(first).getByText("Cancel")); }); expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Save")); fireEvent.click(await screen.findByText("Post"));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    const key = submit.mock.calls[0][0].idempotencyKey;
    await screen.findByRole("alert"); fireEvent.click(screen.getByText("Save")); fireEvent.click(await screen.findByText("Post"));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(2)); expect(submit.mock.calls[1][0].idempotencyKey).toBe(key);
  });
  it("does not repeat the major confirmation on a server-warning retry", async () => {
    const submit = vi.fn().mockRejectedValueOnce(new ApiError({ status: 409, code: "duplicate_warning", message: "Duplicate?" })).mockResolvedValue(null);
    render(<Popup submit={submit} confirmation />);
    fireEvent.click(screen.getByText("Save")); fireEvent.click(await screen.findByText("Post"));
    fireEvent.click(await screen.findByText("Continue anyway"));
    expect(await screen.findByText("Closed")).toBeInTheDocument(); expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1][0].confirmed).toBe(true);
  });
  it("nested popup asks only for its own draft", async () => {
    render(<Popup nested />); fireEvent.change(screen.getByLabelText("Value"), { target: { value: "Parent" } });
    fireEvent.click(screen.getByText("New related"));
    fireEvent.change(screen.getByLabelText("Related value"), { target: { value: "Child" } });
    const dialogs = screen.getAllByRole("dialog"); fireEvent.click(within(dialogs[dialogs.length - 1]).getByText("Cancel"));
    await act(async () => { fireEvent.click(await screen.findByText("Discard changes")); });
    await waitFor(() => expect(screen.queryByLabelText("Related value")).toBeNull()); expect(screen.getByLabelText("Value")).toHaveValue("Parent");
    fireEvent.click(screen.getByText("Cancel")); expect(await screen.findByText("Keep editing")).toBeInTheDocument();
  });
  it("saving a nested popup does not submit or dirty its untouched parent", async () => {
    const submit = vi.fn(async () => null); render(<Popup submit={submit} nested />);
    fireEvent.click(screen.getByText("New related"));
    fireEvent.change(screen.getByLabelText("Related value"), { target: { value: "Related" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByLabelText("Related value")).toBeNull());
    expect(submit).not.toHaveBeenCalled(); fireEvent.click(screen.getByText("Cancel"));
    expect(await screen.findByText("Closed")).toBeInTheDocument(); expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

it("a draft secondary save skips the major confirmation and a clean page's pending confirmation is cancelled on leaving", async () => {
  const primary = vi.fn(async () => null), secondary = vi.fn(async () => null);
  function Choices() { return <><UnsavedChangesGuard /><DialogHost />
    <FormPage title="Order" backTo="/other" backLabel="Orders" onCancel={() => undefined} submitLabel="Place order" confirmSubmit={{ title: "Place order?", confirmLabel: "Place" }}
      onSubmit={primary} secondary={{ label: "Save draft", onSubmit: secondary }}><input aria-label="Order note" /></FormPage></>; }
  const router = createMemoryRouter([{ path: "/", element: <Choices /> }, { path: "/other", element: <p>Other</p> }]);
  render(<RouterProvider router={router} />); fireEvent.click(screen.getByText("Save draft"));
  await waitFor(() => expect(secondary).toHaveBeenCalledTimes(1)); expect(screen.queryByRole("alertdialog")).toBeNull();
  await waitFor(() => expect(screen.getByText("Place order")).not.toBeDisabled()); fireEvent.click(screen.getByText("Place order"));
  expect(await screen.findByRole("alertdialog")).toHaveTextContent("Place order?");
  await act(async () => { await router.navigate("/other"); });
  expect(await screen.findByText("Other")).toBeInTheDocument(); expect(screen.queryByRole("alertdialog")).toBeNull(); expect(primary).not.toHaveBeenCalled();
});

it.each(["Save draft", "Save order", "Save supplier"])("ignores a second click on %s even after a fast response", async (label) => {
  const save = vi.fn(async () => null);
  const form = label === "Save supplier"
    ? <FormDialog open title="Supplier" onOpenChange={() => undefined} submitLabel={label} onSubmit={save}><input /></FormDialog>
    : <FormPage title="Order" backTo="/orders" backLabel="Orders" onCancel={() => undefined} submitLabel="Save order"
        secondary={{ label: "Save draft", onSubmit: save }} onSubmit={save}><input /></FormPage>;
  render(<RouterProvider router={createMemoryRouter([{ path: "/", element: form }])} />);
  const button = screen.getByRole("button", { name: label });
  fireEvent.click(button, { detail: 1 });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button, { detail: 2 });
  expect(save).toHaveBeenCalledTimes(1);
});

it("a completed chooser clears before navigating while a dry run retains its unsaved input", async () => {
  function Steps() {
    const navigate = useNavigate();
    return <><UnsavedChangesGuard /><Link to="/other">Leave</Link>
      <FormPage title="Choose a record" backTo="/other" backLabel="Records" onCancel={() => undefined} submitLabel="Continue"
        onSubmit={async () => { navigate("/other"); return { keepOpen: true, resetDirty: true }; }}
        secondary={{ label: "Check rows", onSubmit: async () => ({ keepOpen: true }) }}><input aria-label="Choice" /></FormPage></>;
  }
  render(<RouterProvider router={createMemoryRouter([{ path: "/", element: <Steps /> }, { path: "/other", element: <p>Next step</p> }])} />);
  fireEvent.change(screen.getByLabelText("Choice"), { target: { value: "42" } });
  fireEvent.click(screen.getByText("Check rows"));
  await waitFor(() => expect(screen.getByText("Continue")).not.toBeDisabled());
  fireEvent.click(screen.getByText("Leave")); fireEvent.click(await screen.findByText("Keep editing"));
  fireEvent.click(screen.getByText("Continue"));
  expect(await screen.findByText("Next step")).toBeInTheDocument(); expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("supports a work-screen message and synchronous clean after saving", async () => {
  function Work() {
    const navigate = useNavigate();
    const { markClean } = useUnsavedChanges(true, "cart-test", undefined, { title: "Leave this sale?", body: "The items in the cart will be cleared." });
    return <><UnsavedChangesGuard /><Link to="/other">Leave</Link><button onClick={() => { markClean(); navigate("/other"); }}>Save sale</button></>;
  }
  render(<RouterProvider router={createMemoryRouter([{ path: "/", element: <Work /> }, { path: "/other", element: <p>Other</p> }])} />);
  fireEvent.click(screen.getByText("Leave")); expect(await screen.findByRole("alertdialog")).toHaveTextContent("Leave this sale?");
  fireEvent.click(screen.getByText("Keep editing")); fireEvent.click(screen.getByText("Save sale")); expect(await screen.findByText("Other")).toBeInTheDocument();
});
