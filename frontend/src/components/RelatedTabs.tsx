import { Link, useLocation } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { relatedPages } from "@/lib/navigation";
import { cn } from "@/lib/utils";

/** Links on top of a list page to the pages that sit under the same menu entry. */
export function RelatedTabs() {
  const { pathname } = useLocation();
  const { staffRole, modules } = useAuth();
  const pages = relatedPages(pathname, staffRole, modules);
  if (!pages.length) return null;
  return (
    <nav aria-label="Related pages" className="mb-4 flex flex-wrap gap-2">
      {pages.map((p) => (
        <Link
          key={p.url}
          to={p.url}
          aria-current={p.url === pathname ? "page" : undefined}
          className={cn(
            "rounded-md border px-3 py-1.5 text-sm font-medium transition-colors",
            p.url === pathname
              ? "border-primary bg-primary text-primary-foreground"
              : "bg-card text-foreground hover:bg-muted",
          )}
        >
          {p.title}
        </Link>
      ))}
    </nav>
  );
}
