import { BRAND } from "@/brand";
import { cn } from "@/lib/utils";

/**
 * The company name as text. The client has not sent a logo yet, and none is to be invented;
 * when it arrives, this is the one place to put the image.
 */
export function BrandLogo({ className }: { className?: string }) {
  return <span className={cn("block whitespace-nowrap font-extrabold tracking-tight text-primary", className)}>{BRAND.name}</span>;
}

export default BrandLogo;
