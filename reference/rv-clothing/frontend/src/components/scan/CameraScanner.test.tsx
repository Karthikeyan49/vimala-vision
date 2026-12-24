import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BarcodeFormat, DecodeHintType } from "@zxing/library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormTouchContext } from "@/components/erp/useTouchedForm";
import { CameraScanButton } from "./CameraScanner";

const { createReader, fallbackStart, fallbackStop } = vi.hoisted(() => ({
  createReader: vi.fn(), fallbackStart: vi.fn(), fallbackStop: vi.fn(),
}));
vi.mock("@zxing/browser", () => ({
  BrowserMultiFormatReader: class {
    constructor(hints: unknown) { createReader(hints); }
    async decodeFromConstraints(constraints: MediaStreamConstraints, preview: HTMLVideoElement, callback: (result: { getText: () => string }) => void) {
      return this.decodeFromStream(await navigator.mediaDevices.getUserMedia(constraints), preview, callback);
    }
    async decodeFromStream(_stream: MediaStream, preview: HTMLVideoElement, callback: (result: { getText: () => string }) => void) {
      fallbackStart(preview, callback);
      return { stop: fallbackStop };
    }
  },
}));

const detect = vi.fn();
const supported = vi.fn();
const createDetector = vi.fn();
class NativeDetector {
  static getSupportedFormats = supported;
  detect = detect;
  constructor(options: unknown) { createDetector(options); }
}

const mediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
const vibrate = Object.getOwnPropertyDescriptor(navigator, "vibrate");
const stopVideo = vi.fn();
const stopOther = vi.fn();
const constrain = vi.fn();
const capabilities = vi.fn();
const settings = vi.fn();
const track = { stop: stopVideo, applyConstraints: constrain, getCapabilities: capabilities, getSettings: settings };
const stream = { getTracks: () => [track, { stop: stopOther }], getVideoTracks: () => [track] } as unknown as MediaStream;
const getUserMedia = vi.fn();
const enumerateDevices = vi.fn();
const vibrateFeedback = vi.fn();

function openScanner() {
  fireEvent.click(screen.getByRole("button", { name: "Scan with camera" }));
  return screen.findByRole("dialog", { name: "Scan with camera" });
}

describe("CameraScanButton", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("BarcodeDetector", NativeDetector);
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia, enumerateDevices } });
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrateFeedback });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(2);
    supported.mockResolvedValue(["code_128", "ean_13", "ean_8", "upc_a", "code_39", "qr_code", "pdf417"]);
    detect.mockResolvedValue([]);
    getUserMedia.mockResolvedValue(stream);
    enumerateDevices.mockResolvedValue([]);
    capabilities.mockReturnValue({});
    settings.mockReturnValue({ deviceId: "back" });
    constrain.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (mediaDevices) Object.defineProperty(navigator, "mediaDevices", mediaDevices);
    else Reflect.deleteProperty(navigator, "mediaDevices");
    if (vibrate) Object.defineProperty(navigator, "vibrate", vibrate);
    else Reflect.deleteProperty(navigator, "vibrate");
  });

  it.each(["insecure context", "missing camera API"])("hides the button with %s", (problem) => {
    if (problem === "insecure context") vi.stubGlobal("isSecureContext", false);
    else Reflect.deleteProperty(navigator, "mediaDevices");
    render(<CameraScanButton onScan={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Scan with camera" })).not.toBeInTheDocument();
  });

  it("uses the native Code 128 detector, trims the read and closes after one code", async () => {
    const onScan = vi.fn();
    const touch = vi.fn();
    detect.mockResolvedValueOnce([{ rawValue: "   " }, { rawValue: "  PC-12  " }, { rawValue: "PC-13" }]);
    render(<FormTouchContext.Provider value={touch}><CameraScanButton onScan={onScan} /></FormTouchContext.Provider>);
    await openScanner();
    await waitFor(() => expect(onScan).toHaveBeenCalledExactlyOnceWith("PC-12"));
    expect(getUserMedia).toHaveBeenCalledWith({ audio: false, video: { facingMode: "environment" } });
    expect(createDetector).toHaveBeenCalledWith({ formats: ["code_128", "ean_13", "ean_8", "upc_a", "code_39", "qr_code"] });
    expect(createReader).not.toHaveBeenCalled();
    expect(vibrateFeedback).toHaveBeenCalledWith(60);
    expect(touch).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(stopVideo).toHaveBeenCalledOnce();
    expect(stopOther).toHaveBeenCalledOnce();
  });

  it("uses ZXing for the required formats when native Code 128 is unavailable", async () => {
    supported.mockResolvedValue(["qr_code"]);
    const onScan = vi.fn();
    render(<CameraScanButton onScan={onScan} />);
    await openScanner();
    await waitFor(() => expect(fallbackStart).toHaveBeenCalledOnce());
    expect(createDetector).not.toHaveBeenCalled();
    expect(createReader).toHaveBeenCalledWith(new Map([[DecodeHintType.POSSIBLE_FORMATS, [
      BarcodeFormat.CODE_128, BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.CODE_39, BarcodeFormat.QR_CODE,
    ]]]));
    act(() => fallbackStart.mock.calls[0][1]({ getText: () => "  8900000000001  " }));
    expect(onScan).toHaveBeenCalledExactlyOnceWith("8900000000001");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(fallbackStop).toHaveBeenCalledOnce();
    expect(stopVideo).toHaveBeenCalledOnce();
  });

  it("counts distinct continuous reads and allows the same code after two seconds", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(10000);
    detect.mockResolvedValueOnce([{ rawValue: "PC-1" }, { rawValue: "PC-2" }, { rawValue: "PC-1" }]);
    const onScan = vi.fn();
    render(<CameraScanButton onScan={onScan} continuous />);
    await openScanner();
    expect(await screen.findByText("Last: PC-2 · 2 scanned")).toBeInTheDocument();
    await waitFor(() => expect(onScan.mock.calls).toEqual([["PC-1"], ["PC-2"]]));
    clock.mockReturnValue(12000);
    detect.mockResolvedValueOnce([{ rawValue: "PC-1" }]);
    expect(await screen.findByText("Last: PC-1 · 3 scanned")).toBeInTheDocument();
    await waitFor(() => expect(onScan).toHaveBeenCalledTimes(3));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(stopVideo).toHaveBeenCalledOnce();
  });

  it("counts a label kept in front of the camera once", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(10000);
    detect.mockResolvedValueOnce([{ rawValue: "PC-1" }]);
    const onScan = vi.fn();
    render(<CameraScanButton onScan={onScan} continuous />);
    await openScanner();
    expect(await screen.findByText("Last: PC-1 · 1 scanned")).toBeInTheDocument();
    // Still in view 1.5 s and 3 s later: each read is under 2 s after the one before.
    for (const at of [11500, 13000]) {
      clock.mockReturnValue(at);
      const before = detect.mock.calls.length;
      detect.mockResolvedValueOnce([{ rawValue: "PC-1" }]);
      await waitFor(() => expect(detect.mock.calls.length).toBeGreaterThan(before + 1), { timeout: 2000 });
    }
    expect(screen.getByText("Last: PC-1 · 1 scanned")).toBeInTheDocument();
    expect(onScan).toHaveBeenCalledOnce();
  });

  it("delivers rapid reads in order when a screen awaits a lookup", async () => {
    let completeLookup: () => void;
    const lookup = new Promise<void>((resolve) => { completeLookup = resolve; });
    const onScan = vi.fn().mockReturnValueOnce(lookup);
    detect.mockResolvedValueOnce([{ rawValue: "PC-1" }, { rawValue: "PC-2" }]);
    render(<CameraScanButton onScan={onScan} continuous />);
    await openScanner();
    expect(await screen.findByText("Last: PC-2 · 2 scanned")).toBeInTheDocument();
    expect(onScan).toHaveBeenCalledExactlyOnceWith("PC-1");
    completeLookup!();
    await waitFor(() => expect(onScan.mock.calls).toEqual([["PC-1"], ["PC-2"]]));
  });

  it.each(["close", "unmount", "hide the page"])("stops every track when you %s", async (action) => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const { unmount } = render(<CameraScanButton onScan={vi.fn()} />);
    await openScanner();
    await waitFor(() => expect(detect).toHaveBeenCalled());
    if (action === "close") fireEvent.click(screen.getByText("Close", { selector: "button" }));
    if (action === "unmount") unmount();
    if (action === "hide the page") {
      visibility.mockReturnValue("hidden");
      fireEvent(document, new Event("visibilitychange"));
    }
    expect(stopVideo).toHaveBeenCalledOnce();
    expect(stopOther).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("stops a late ZXing stream if the dialog closed while permission was pending", async () => {
    vi.stubGlobal("BarcodeDetector", undefined);
    let grant: (stream: MediaStream) => void;
    getUserMedia.mockReturnValue(new Promise<MediaStream>((resolve) => { grant = resolve; }));
    render(<CameraScanButton onScan={vi.fn()} />);
    await openScanner();
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByText("Close", { selector: "button" }));
    await act(async () => grant!(stream));
    expect(stopVideo).toHaveBeenCalledOnce();
    expect(stopOther).toHaveBeenCalledOnce();
    expect(fallbackStart).not.toHaveBeenCalled();
  });

  it.each([
    ["NotAllowedError", "Camera blocked. Allow the camera for this site in the browser settings, then try again."],
    ["NotFoundError", "No camera found."],
    ["NotReadableError", "The camera is busy in another app."],
  ])("shows a readable %s error and can retry", async (name, message) => {
    getUserMedia.mockRejectedValueOnce(new DOMException("", name));
    render(<CameraScanButton onScan={vi.fn()} />);
    await openScanner();
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(detect).toHaveBeenCalled());
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("offers a torch on supported tracks and switches between available cameras", async () => {
    capabilities.mockReturnValue({ torch: true });
    enumerateDevices.mockResolvedValue([{ kind: "videoinput", deviceId: "back" }, { kind: "videoinput", deviceId: "front" }]);
    render(<CameraScanButton onScan={vi.fn()} />);
    await openScanner();
    fireEvent.click(await screen.findByRole("button", { name: "Torch on" }));
    expect(await screen.findByRole("button", { name: "Torch off" })).toHaveAttribute("aria-pressed", "true");
    expect(constrain).toHaveBeenCalledWith({ advanced: [{ torch: true }] });
    fireEvent.click(screen.getByRole("button", { name: "Switch camera" }));
    await waitFor(() => expect(getUserMedia).toHaveBeenLastCalledWith({ audio: false, video: { deviceId: { exact: "front" } } }));
    expect(stopVideo).toHaveBeenCalledOnce();
  });
});
