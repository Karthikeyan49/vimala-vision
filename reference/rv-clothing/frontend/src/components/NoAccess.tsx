import { Link } from "react-router-dom";
import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";

/**
 * What a route shows when the signed-in role lacks its permission — an honest
 * answer instead of a page full of failed requests. The server refuses the
 * data regardless; this only explains why.
 */
export function NoAccess({
  title = "No access",
  message,
  fullScreen = false,
}: {
  title?: string;
  message?: string;
  /** For routes rendered without the dashboard shell (print pages). */
  fullScreen?: boolean;
}) {
  const { homePath } = useAuth();

  const card = (
    <div className="bg-card rounded-xl border shadow-sm">
      <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
        <span className="grid h-12 w-12 place-items-center rounded-xl bg-muted">
          <ShieldAlert className="h-6 w-6 text-muted-foreground" />
        </span>
        <h1 className="text-xl font-semibold text-card-foreground">{title}</h1>
        <p className="max-w-md text-sm text-muted-foreground">
          {message ??
            "Your login does not include this screen. If you need it, ask the owner to change your role on the Users page."}
        </p>
        <Button asChild variant="outline">
          <Link
            to={homePath}
            className="inline-flex h-9 items-center justify-center rounded-md border border-input bg-card px-4 text-sm font-medium text-foreground shadow-xs transition-colors hover:border-primary/40 hover:bg-muted/80"
          >
            Go to my home page
          </Link>
        </Button>
      </div>
    </div>
  );

  return <div className={cn(fullScreen && "flex min-h-full items-center justify-center bg-background p-4")}>{card}</div>;
}

export default NoAccess;
