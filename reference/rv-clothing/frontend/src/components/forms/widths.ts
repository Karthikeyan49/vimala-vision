/**
 * The width a box takes when nothing else sets it (docs/UI-COMPONENT-GUIDE.md §5 "size a box to its
 * value"): wide enough for the longest value people type, never the whole row of a wide form. A
 * quantity "1,25,000.5 m", an amount "12,50,000.50", a rate "18.75 %", a mobile with its +91, a date.
 * Inside a table cell the column sets the width, so the cap goes (IN_CELL). In a form's two-in-a-row grid every box
 * fills its half, so the edges line up: record-form.css sets --field-cap to none there.
 */
export const FIELD_WIDTH = {
  count: "max-w-[var(--field-cap,12rem)]",
  money: "max-w-[var(--field-cap,15rem)]",
  percent: "max-w-[var(--field-cap,9rem)]",
  phone: "max-w-[var(--field-cap,16rem)]",
  date: "max-w-[var(--field-cap,13rem)]",
} as const;

/** Lifts the cap inside a table cell: a line table's column decides how wide its boxes are. */
export const IN_CELL = "[td_&]:max-w-none";
