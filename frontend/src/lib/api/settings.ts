import { apiFetch } from "./client";

export interface FuelSetting {
  name: string;
  unit: string;
  defaultPrice: number;
  enabled: boolean;
}

export interface SettingsData {
  store_slug?: string;
  company_name: string;
  company_logo?: string;
  company_primary_color?: string;
  gstin: string;
  company_email: string;
  company_phone: string;
  company_address: string;
  contact_email: string;
  contact_phone: string;
  contact_address: string;
  delivery_fee: number;
  gst_rate: number;
  pellet_price: number;
  conversion_factor: number;
  fuels: FuelSetting[];
  notifications: {
    order_alerts: boolean;
    low_stock: boolean;
    new_customer: boolean;
  };
  /** 12-hour AM/PM string, e.g. "10:30 AM" — morning check-in cutoff. Late check-ins → Half-day; no check-in → Auto-Absent. */
  attendance_cutoff_time: string;
  /** 12-hour AM/PM string, e.g. "05:00 PM" — evening check-out cutoff. Early check-outs → Half-day. */
  attendance_checkout_cutoff_time: string;
  /** CSV of weekday numbers (0=Sun … 6=Sat), e.g. "1,2,3,4,5,6". Auto-absent skips non-listed days. */
  attendance_working_days: string;
  /**
   * Do the prices typed on a sale already include GST?
   *
   * True means the tax is worked back OUT of each amount, so the invoice total
   * matches what the customer actually pays. False means it is ADDED on top.
   * Getting it backwards moves every figure on a tax invoice by the GST rate,
   * which is why it is one company-wide answer rather than a question asked at
   * print time.
   */
  mptv_prices_include_gst: boolean;
}

interface ApiResponse<T> {
  success: boolean;
  data: T;
  message: string;
}

export const settingsApi = {
  get(): Promise<SettingsData> {
    return apiFetch<ApiResponse<SettingsData>>("/admin/settings").then((r) => r.data);
  },

  update(payload: Partial<SettingsData>): Promise<SettingsData> {
    return apiFetch<ApiResponse<SettingsData>>("/admin/settings", {
      method: "PUT",
      body: JSON.stringify(payload),
    }).then((r) => r.data);
  },
};
