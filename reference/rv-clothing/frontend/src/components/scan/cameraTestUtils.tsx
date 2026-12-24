import { fireEvent, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { CameraScanButton } from "./CameraScanner";

let nextCode = "";

export function MockCameraScanButton({ onScan, disabled }: ComponentProps<typeof CameraScanButton>) {
  return (
    <button type="button" disabled={disabled} aria-label="Scan with camera" onClick={() => void onScan(nextCode)}>
      Camera
    </button>
  );
}

// eslint-disable-next-line react-refresh/only-export-components -- Only Vitest imports this helper.
export function readCamera(code: string, queries: Pick<typeof screen, "getByRole"> = screen) {
  nextCode = code;
  fireEvent.click(queries.getByRole("button", { name: "Scan with camera" }));
}
