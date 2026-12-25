import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/client";
import { createOutbox, type Parcel, type Shelf } from "./outbox";

const shelf = (): Shelf & { box: Map<string, Parcel> } => { const box = new Map<string, Parcel>(); return { box, all: async () => [...box.values()].map((p) => ({ ...p, photos: [...p.photos] })), put: async (p) => { box.set(p.id, p); }, del: async (id) => { box.delete(id); } }; };
const job = (ticketId: number) => ({ who: "7", ticketId, title: `T${ticketId}`, body: { result: "full" }, photos: [{ type: "issue" as const, file: new File(["a"], "a.jpg") }, { type: "power" as const, file: new File(["b"], "b.jpg") }] });

describe("the phone's outbox", () => {
  it("sends both photos and then the job, once", async () => {
    const s = shelf(); const calls: string[] = [];
    const o = createOutbox(s, { photo: async (p, i) => { calls.push(p.photos[i].type); }, finish: async () => { calls.push("finish"); return "Fixed"; } });
    await o.add(job(1));
    const [a, b] = await Promise.all([o.send("7"), o.send("7")]);
    expect(calls).toEqual(["issue", "power", "finish"]); expect(a).toEqual(b); expect(s.box.size).toBe(0);
  });
  it("keeps everything without internet, and does not send a photo twice when it returns", async () => {
    const s = shelf(); const keys: string[] = []; let line = 1;
    const o = createOutbox(s, { photo: async (p, i) => { if (line-- <= 0) throw new TypeError("Failed to fetch"); keys.push(p.photos[i].key); }, finish: async (p) => { keys.push(p.finishKey); return "Fixed"; } });
    await o.add(job(1));
    expect(await o.send("7")).toEqual([]); expect(s.box.size).toBe(1);
    line = 9;
    expect(await o.send("7")).toHaveLength(1); expect(new Set(keys).size).toBe(3); expect(keys).toHaveLength(3);
  });
  it("uses the same key when the answer was lost", async () => {
    const s = shelf(); const keys: string[] = []; let lost = true;
    const o = createOutbox(s, { photo: async () => undefined, finish: async (p) => { keys.push(p.finishKey); if (lost) { lost = false; throw new TypeError("gone"); } return "Fixed"; } });
    await o.add(job(1)); await o.send("7"); await o.send("7");
    expect(keys).toHaveLength(2); expect(keys[0]).toBe(keys[1]);
  });
  it("keeps a refused job with its reason, and still sends the next one", async () => {
    const s = shelf();
    const o = createOutbox(s, { photo: async () => undefined, finish: async (p) => { if (p.ticketId === 1) throw new ApiError("This ticket is already closed", 409, null); return "Fixed"; } });
    await o.add(job(1)); await new Promise((r) => setTimeout(r, 2)); await o.add(job(2));
    expect((await o.send("7")).map((x) => x.ticketId)).toEqual([2]);
    expect((await o.list("7")).map((p) => p.problem)).toEqual(["This ticket is already closed"]);
    expect(await o.send("7")).toEqual([]);
  });
  it("never sends another person's job", async () => {
    const s = shelf(); const o = createOutbox(s, { photo: async () => undefined, finish: async () => "x" });
    await o.add(job(1)); expect(await o.send("8")).toEqual([]); expect(s.box.size).toBe(1);
  });
});
