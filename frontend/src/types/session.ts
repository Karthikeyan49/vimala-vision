/** A device this login is signed in on (backend DeviceSessions::openFor). */
export interface SignedInDevice {
  id: number;
  /** "Chrome on Android", read from the browser that signed in. */
  device: string;
  ip_address: string | null;
  signed_in_at: string;
  last_active_at: string;
  /** Only on GET /auth/sessions: the device asking. */
  current?: boolean;
}

/** The 409 a sign-in gets when the login is already on its limit of devices. */
export interface DeviceLimit {
  limit: number;
  devices: SignedInDevice[];
}
