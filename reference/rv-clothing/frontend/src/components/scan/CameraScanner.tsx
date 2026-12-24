import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Camera, Flashlight, SwitchCamera } from "lucide-react";
import { toast } from "sonner";
import type { IScannerControls } from "@zxing/browser";
import { useFormTouch } from "@/components/erp/useTouchedForm";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { errorMessage } from "@/lib/api/errors";
import { useCameraAvailable } from "./useCameraAvailable";

const FORMATS = ["code_128", "ean_13", "ean_8", "upc_a", "code_39", "qr_code"];
const REPEAT_DELAY = 2000;

type NativeDetector = {
  new (options: { formats: string[] }): {
    detect(video: HTMLVideoElement): Promise<{ rawValue: string }[]>;
  };
  getSupportedFormats(): Promise<string[]>;
};
type CameraWindow = Window & { BarcodeDetector?: NativeDetector; webkitAudioContext?: typeof AudioContext };
type TorchCapabilities = MediaTrackCapabilities & { torch?: boolean };
type TorchSettings = MediaTrackConstraintSet & { torch: boolean };

let audio: AudioContext | undefined;

function enableBeep() {
  try {
    const Audio = window.AudioContext ?? (window as CameraWindow).webkitAudioContext;
    if (!Audio) return;
    audio ??= new Audio();
    if (audio.state === "suspended") void audio.resume().catch(() => {});
  } catch {
    // Scanning still works if audio is unavailable.
  }
}

function giveFeedback() {
  try {
    if (audio?.state === "running") {
      const beep = audio.createOscillator();
      const volume = audio.createGain();
      beep.frequency.value = 850;
      volume.gain.value = 0.12;
      beep.connect(volume).connect(audio.destination);
      beep.onended = () => { beep.disconnect(); volume.disconnect(); };
      beep.start();
      beep.stop(audio.currentTime + 0.08);
    }
  } catch {
    // Feedback is best effort.
  }
  navigator.vibrate?.(60);
}

async function createNativeDetector() {
  const Detector = (window as CameraWindow).BarcodeDetector;
  if (!Detector) return null;
  try {
    const formats = await Detector.getSupportedFormats();
    if (formats.includes("code_128")) return new Detector({ formats: FORMATS.filter((format) => formats.includes(format)) });
  } catch {
    // Use ZXing if the browser exposes a detector that cannot start.
  }
  return null;
}

function cameraError(error: unknown) {
  switch ((error as { name?: string } | null)?.name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "Camera blocked. Allow the camera for this site in the browser settings, then try again.";
    case "NotFoundError":
    case "DevicesNotFoundError":
    case "OverconstrainedError":
      return "No camera found.";
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return "The camera is busy in another app.";
    default:
      return "Could not start the camera.";
  }
}

interface CameraScanButtonProps {
  onScan: (code: string) => void | Promise<void>;
  continuous?: boolean;
  label?: string;
  disabled?: boolean;
}

export function CameraScanButton({ onScan, continuous = false, label = "Scan with camera", disabled }: CameraScanButtonProps) {
  const available = useCameraAvailable();
  const touch = useFormTouch();
  const [open, setOpen] = useState(false);
  const latestScan = useRef(onScan);
  const mounted = useRef(false);
  const queue = useRef(Promise.resolve());
  useLayoutEffect(() => { latestScan.current = onScan; }, [onScan]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const deliver = useCallback((code: string) => {
    const run = async () => {
      if (!mounted.current) return;
      touch();
      await latestScan.current(code);
    };
    const reportError = (cause: unknown) => {
      if (mounted.current) toast.error(errorMessage(cause));
    };
    if (!continuous) {
      void run().catch(reportError);
      return;
    }
    // Let each screen finish its lookup and update its count before handing it the next read.
    queue.current = queue.current.then(run).catch(reportError)
      .then(() => new Promise<void>((resolve) => window.setTimeout(resolve, 0)));
  }, [continuous, touch]);
  const close = useCallback(() => setOpen(false), []);

  if (!available) return null;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" size="icon" variant="outline" aria-label={label} title={label} disabled={disabled} onClick={enableBeep}>
          <Camera />
        </Button>
      </DialogTrigger>
      {open && (
        <DialogContent className="flex min-w-0 flex-col overflow-x-hidden max-sm:inset-0 max-sm:h-[100dvh] max-sm:max-h-none max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:border-0 max-sm:p-4 [&>button:last-child]:hidden">
          <CameraScanner onScan={deliver} continuous={continuous} onClose={close} />
        </DialogContent>
      )}
    </Dialog>
  );
}

function CameraScanner({ onScan, continuous, onClose }: {
  onScan: (code: string) => void;
  continuous: boolean;
  onClose: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<MediaStreamTrack | null>(null);
  const recent = useRef(new Map<string, number>());
  const [attempt, setAttempt] = useState({ id: 0, deviceId: "" });
  const [devices, setDevices] = useState<string[]>([]);
  const [activeDevice, setActiveDevice] = useState("");
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [hasTorch, setHasTorch] = useState(false);
  const [torch, setTorch] = useState(false);
  const [lastRead, setLastRead] = useState({ code: "", count: 0 });

  useEffect(() => {
    const preview = video.current;
    if (!preview) return;
    let stopped = false;
    let stream: MediaStream | undefined;
    let controls: IScannerControls | undefined;
    let timer: number | undefined;
    const constraints: MediaStreamConstraints = {
      audio: false,
      video: attempt.deviceId ? { deviceId: { exact: attempt.deviceId } } : { facingMode: "environment" },
    };

    const stopControls = (scanner: IScannerControls) => {
      // ZXing can return a promise when it turns off the torch.
      void Promise.resolve(scanner.stop()).catch(() => {});
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((item) => item.stop());
      if (controls) stopControls(controls);
      preview.srcObject = null;
      track.current = null;
    };
    const acceptRead = (raw: string) => {
      const code = raw.trim();
      if (stopped || !code) return;
      const now = Date.now();
      for (const [value, time] of recent.current) {
        if (now - time >= REPEAT_DELAY) recent.current.delete(value);
      }
      // A label kept in front of the camera keeps being seen: count it again only after it was out of view for 2 s.
      const seen = recent.current.has(code);
      recent.current.set(code, now);
      if (seen) return;
      giveFeedback();
      if (continuous) setLastRead((last) => ({ code, count: last.count + 1 }));
      else { stop(); onClose(); }
      onScan(code);
    };
    const ownStream = (media: MediaStream) => {
      if (stopped) {
        media.getTracks().forEach((item) => item.stop());
        return false;
      }
      stream = media;
      track.current = media.getVideoTracks()[0] ?? null;
      setHasTorch((track.current?.getCapabilities?.() as TorchCapabilities | undefined)?.torch === true);
      setActiveDevice(track.current?.getSettings?.().deviceId ?? attempt.deviceId);
      void navigator.mediaDevices.enumerateDevices?.().then((list) => {
        if (!stopped) setDevices(list.filter((device) => device.kind === "videoinput" && device.deviceId).map((device) => device.deviceId));
      }).catch(() => {});
      return true;
    };
    const fail = (cause: unknown) => {
      if (stopped) return;
      stop();
      setReady(false);
      setError(cameraError(cause));
    };
    const start = async () => {
      const detector = await createNativeDetector();
      if (stopped) return;
      if (detector) {
        const media = await navigator.mediaDevices.getUserMedia(constraints);
        if (!ownStream(media)) return;
        preview.srcObject = media;
        await preview.play();
        if (stopped) return;
        setReady(true);
        const detect = async () => {
          try {
            if (preview.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
              const hits = await detector.detect(preview);
              for (const hit of hits) acceptRead(hit.rawValue);
            }
            if (!stopped) timer = window.setTimeout(() => void detect(), 120);
          } catch (cause) {
            fail(cause);
          }
        };
        void detect();
        return;
      }

      const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
        import("@zxing/browser"), import("@zxing/library"),
      ]);
      if (stopped) return;
      // Capture the stream before ZXing waits for playback, so closing during startup can stop it.
      class CameraReader extends BrowserMultiFormatReader {
        override decodeFromStream(...args: Parameters<typeof BrowserMultiFormatReader.prototype.decodeFromStream>) {
          if (!ownStream(args[0])) return Promise.reject(new Error("Camera closed"));
          return super.decodeFromStream(...args);
        }
      }
      const hints = new Map([[DecodeHintType.POSSIBLE_FORMATS, [
        BarcodeFormat.CODE_128, BarcodeFormat.EAN_13, BarcodeFormat.EAN_8,
        BarcodeFormat.UPC_A, BarcodeFormat.CODE_39, BarcodeFormat.QR_CODE,
      ]]]);
      const scanner = await new CameraReader(hints).decodeFromConstraints(constraints, preview, (result) => {
        if (result) acceptRead(result.getText());
      });
      if (stopped) stopControls(scanner);
      else {
        controls = scanner;
        setReady(true);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        stop();
        onClose();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    if (document.visibilityState === "hidden") onVisibilityChange();
    else void start().catch(fail);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      stop();
    };
  }, [attempt, continuous, onScan, onClose]);

  const restart = (deviceId: string) => {
    setError("");
    setReady(false);
    setHasTorch(false);
    setTorch(false);
    setAttempt((prev) => ({ id: prev.id + 1, deviceId }));
  };

  const toggleTorch = async () => {
    const current = track.current;
    const settings: TorchSettings = { torch: !torch };
    try {
      await current?.applyConstraints({ advanced: [settings] });
      if (track.current === current) setTorch(!torch);
    } catch {
      if (track.current === current) setHasTorch(false);
    }
  };

  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>Scan with camera</DialogTitle>
        <DialogDescription>Point the camera at the barcode.</DialogDescription>
      </DialogHeader>
      <div className="relative min-h-40 min-w-0 flex-1 overflow-hidden rounded-lg bg-black sm:aspect-video sm:flex-none">
        <video key={attempt.id} ref={video} autoPlay muted playsInline className="absolute inset-0 size-full object-contain" />
        {!error && <div aria-hidden className="pointer-events-none absolute inset-x-[8%] inset-y-[30%] rounded-lg border-2 border-white/90" />}
        {!ready && !error && <p role="status" className="absolute inset-x-0 bottom-4 text-center text-sm text-white">Starting camera…</p>}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {continuous && lastRead.count > 0 && (
        <p role="status" className="min-w-0 break-all text-sm">Last: {lastRead.code} · {lastRead.count} scanned</p>
      )}
      <div className="flex shrink-0 flex-wrap gap-2">
        {error && <Button type="button" onClick={() => restart(attempt.deviceId)}>Try again</Button>}
        {ready && hasTorch && (
          <Button type="button" variant={torch ? "default" : "outline"} aria-pressed={torch} onClick={() => void toggleTorch()}>
            <Flashlight />{torch ? "Torch off" : "Torch on"}
          </Button>
        )}
        {(ready || error) && devices.length > 1 && (
          <Button type="button" variant="outline" onClick={() => restart(devices[(devices.indexOf(activeDevice) + 1) % devices.length])}>
            <SwitchCamera />Switch camera
          </Button>
        )}
        <Button type="button" variant={error ? "outline" : "default"} className="ml-auto" onClick={onClose}>
          {continuous ? "Done" : "Close"}
        </Button>
      </div>
    </>
  );
}
