import type { Config } from "tailwindcss";
import { navy, status, statusPlugin } from "./tailwind.status";

export default {
  darkMode: ["class"],
  content: ["./pages/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  prefix: "",
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: {
        "2xl": "1400px",
      },
    },
    extend: {
      // Amber, red, green… boxes, their borders and their text: the same class is right in light and dark.
      backgroundColor: status.background,
      gradientColorStops: status.background,
      borderColor: status.border,
      textColor: { ...status.text, warning: "hsl(var(--warning-text))" },
      fontFamily: {
        sans: ["Inter", "system-ui", "Segoe UI", "Roboto", "sans-serif"],
        // Document numbers, codes and keys: the same font as the text, not a typewriter one.
        mono: ["Inter", "system-ui", "Segoe UI", "Roboto", "sans-serif"],
      },
      colors: {
        ink: {
          DEFAULT: "#0f1729",
          deep: "#0f1729",
        },
        // The brand navy. The numbered steps (bg-sky-50, text-sky-700…) are navy too, so no page shows a sky blue.
        sky: {
          DEFAULT: "#2e3192",
          dark: "#23266f",
          light: "#7b80dd",
          ...navy,
        },
        flare: "#ff1f5a",
        surface: {
          DEFAULT: "#ffffff",
          tint: "#f5f5fc",
        },
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        field: "hsl(var(--field))",
        success: {
          DEFAULT: "hsl(var(--success))",
          foreground: "hsl(var(--success-foreground))",
        },
        warning: {
          DEFAULT: "hsl(var(--warning))",
          foreground: "hsl(var(--warning-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        // The header avatar used to borrow the rail's colours, which only worked
        // while the rail was navy — on a light rail it would become a pale disc
        // on a white bar and disappear. Its own token, so the two can move apart.
        "brand-ink": {
          DEFAULT: "hsl(var(--brand-ink))",
          foreground: "hsl(var(--brand-ink-foreground))",
        },
        sidebar: {
          DEFAULT: "hsl(var(--sidebar-background))",
          foreground: "hsl(var(--sidebar-foreground))",
          primary: "hsl(var(--sidebar-primary))",
          "primary-foreground": "hsl(var(--sidebar-primary-foreground))",
          // The active chip is a solid fill, so its icon has to read against
          // that fill rather than beside it — a separate token from the label.
          "primary-icon": "hsl(var(--sidebar-primary-icon))",
          muted: "hsl(var(--sidebar-muted))",
          accent: "hsl(var(--sidebar-accent))",
          "accent-foreground": "hsl(var(--sidebar-accent-foreground))",
          border: "hsl(var(--sidebar-border))",
          ring: "hsl(var(--sidebar-ring))",
        },
        status: {
          delivered: "hsl(var(--status-delivered))",
          processing: "hsl(var(--status-processing))",
          shipped: "hsl(var(--status-shipped))",
          pending: "hsl(var(--status-pending))",
          confirmed: "hsl(var(--status-confirmed))",
          "out-for-delivery": "hsl(var(--status-out-for-delivery))",
          cancelled: "hsl(var(--status-cancelled))",
          returned: "hsl(var(--status-returned))",
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
        // The rail's own corner. Named rather than written as rounded-[8px] at
        // each call site, so the nav items cannot drift apart.
        nav: "8px",
      },
      keyframes: {
        "accordion-down": {
          from: {
            height: "0",
          },
          to: {
            height: "var(--radix-accordion-content-height)",
          },
        },
        "accordion-up": {
          from: {
            height: "var(--radix-accordion-content-height)",
          },
          to: {
            height: "0",
          },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
      },
    },
  },
  plugins: [require("tailwindcss-animate"), statusPlugin],
} satisfies Config;
