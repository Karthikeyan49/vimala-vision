export function useCameraAvailable() {
  return typeof window !== "undefined" &&
    window.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === "function";
}
