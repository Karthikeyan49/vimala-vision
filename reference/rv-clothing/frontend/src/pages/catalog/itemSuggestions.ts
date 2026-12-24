/**
 * Common choices for the item form's free-text fields, offered under whatever has already been saved.
 * Nothing here limits what can be entered: any other value can still be typed and used.
 */
import type { Suggestion } from "@/components/forms";
import type { ItemType } from "@/types/common";

export const CATEGORY_CHOICES: Record<ItemType, string[]> = {
  fabric: ["Shirting", "Suiting", "Twill", "Poplin", "Oxford", "Drill", "Lining", "Knit fabric"],
  garment: ["Shirt", "Trouser", "Shorts", "Pinafore", "Skirt", "Frock", "T-shirt", "Track suit", "Blazer", "Sweater", "Scrubs", "Apron", "Salwar set"],
  cut_kit: ["Shirt piece", "Trouser piece", "Uniform set", "Pinafore piece", "Salwar piece", "Suit piece"],
  accessory: ["Belt", "Tie", "Socks", "Badge", "ID card holder", "Buttons", "Lace", "Zip", "Thread", "Cap", "Bag"],
  essential: ["Hostel", "Bedding", "Towel", "Plate", "Tumbler", "Trunk", "Bucket", "Footwear", "Books"],
};

export const TYPE_CHOICES: Record<ItemType, string[]> = {
  fabric: ["Plain", "Checks", "Stripes", "Printed", "Twill weave", "Dobby"],
  garment: ["Full sleeve", "Half sleeve", "Sleeveless", "Regular", "Slim", "Elastic waist", "Belted"],
  cut_kit: ["Regular", "Full sleeve", "Half sleeve"],
  accessory: ["Elastic", "Woven", "Leather", "Metal", "Plastic"],
  essential: ["Single", "Double", "Small", "Medium", "Large", "Steel", "Plastic"],
};

export const GROUP_CHOICES = ["Shirts", "Trousers", "Skirts & pinafores", "T-shirts", "Blazers & sweaters", "Sportswear", "Fabrics", "Accessories", "Hostel items"];
export const SECTION_GROUP_CHOICES = ["Readymades", "Fabrics", "Accessories", "Hostel essentials"];
export const SECTION_CHOICES = ["Uniforms", "Suiting", "Shirting", "Sportswear", "Accessories", "Hostel"];
export const FLOOR_CHOICES = ["Ground", "First", "Second", "Third", "Basement"];
export const COLOUR_CHOICES = ["White", "Navy blue", "Sky blue", "Royal blue", "Black", "Grey", "Maroon", "Red", "Bottle green", "Khaki", "Cream", "Yellow", "Checks", "Stripes", "Printed"];
export const COMPOSITION_CHOICES = ["100% Cotton", "Poly-cotton 65/35", "Poly-cotton 50/50", "100% Polyester", "Poly-viscose 65/35", "Viscose", "Linen", "Wool blend", "Nylon", "Cotton lycra"];
export const CLASS_RANGE_CHOICES = ["LKG-UKG", "LKG-5", "1-5", "6-8", "6-10", "9-10", "11-12", "LKG-12"];
export const WASH_CARE_CHOICES = ["Machine wash", "Hand wash", "Wash in cold water", "Do not bleach", "Dry in shade", "Do not tumble dry", "Warm iron", "Dry clean only"];

/** The school year under way (April to March) and the two after it, then the usual seasons. */
export function seasonChoices(today: Date = new Date()): string[] {
  const first = today.getMonth() >= 3 ? today.getFullYear() : today.getFullYear() - 1;
  const years = [0, 1, 2].map((i) => `${first + i}-${String((first + i + 1) % 100).padStart(2, "0")}`);
  return [...years, "All year", "Summer", "Winter"];
}

/** HSN headings this trade uses. A help for choosing only: the accountant confirms the code and its GST rate. */
export const HSN_CHOICES: Suggestion[] = [
  { value: "5208", hint: "Cotton fabric, up to 200 gsm" },
  { value: "5209", hint: "Cotton fabric, above 200 gsm" },
  { value: "5210", hint: "Cotton-blend fabric, up to 200 gsm" },
  { value: "5211", hint: "Cotton-blend fabric, above 200 gsm" },
  { value: "5407", hint: "Synthetic filament fabric" },
  { value: "5513", hint: "Poly-cotton fabric, light" },
  { value: "5515", hint: "Other synthetic staple fabric" },
  { value: "6105", hint: "Boys' / men's shirts, knitted" },
  { value: "6109", hint: "T-shirts and vests, knitted" },
  { value: "6112", hint: "Track suits, knitted" },
  { value: "6203", hint: "Boys' / men's trousers, shorts, suits" },
  { value: "6204", hint: "Girls' / women's skirts, dresses, suits" },
  { value: "6205", hint: "Boys' / men's shirts" },
  { value: "6206", hint: "Girls' / women's blouses and shirts" },
  { value: "6211", hint: "Track suits and other garments" },
  { value: "6215", hint: "Ties" },
  { value: "6217", hint: "Other garment accessories" },
  { value: "6115", hint: "Socks" },
  { value: "6302", hint: "Bed linen and towels" },
  { value: "9404", hint: "Mattresses and pillows" },
  { value: "6402", hint: "Footwear, rubber or plastic" },
  { value: "6403", hint: "Footwear, leather upper" },
  { value: "4202", hint: "Trunks and bags" },
  { value: "4203", hint: "Leather belts" },
  { value: "9606", hint: "Buttons" },
  { value: "5807", hint: "Cloth badges and labels" },
  { value: "7323", hint: "Steel plates and utensils" },
  { value: "3924", hint: "Plastic tableware and household items" },
  { value: "4820", hint: "Notebooks and registers" },
];
