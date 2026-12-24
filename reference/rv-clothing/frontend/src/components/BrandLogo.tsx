import { BRAND } from "@/brand";
import { useTheme } from "@/lib/theme";

/** The RV Clothing logo with its name; white on the dark theme. Size it by height ("h-10"). */
export function BrandLogo({ className }: { className?: string }) {
  const { theme } = useTheme();
  return <img src={theme === "dark" ? BRAND.logoOnDarkSrc : BRAND.logoSrc} alt={BRAND.name} className={className} />;
}

export default BrandLogo;
