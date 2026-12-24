import { Link, useLocation } from "react-router-dom";
import { SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";

/** An address no route answers — shown inside the shell, so the menu is still there. */
const NotFound = () => {
  const location = useLocation();
  const { homePath } = useAuth();

  return (
    <div className="space-y-6">
      <div className="bg-card rounded-xl border shadow-sm">
        <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
          <span className="grid h-12 w-12 place-items-center rounded-xl bg-muted">
            <SearchX className="h-6 w-6 text-muted-foreground" />
          </span>
          <h1 className="text-xl font-semibold text-card-foreground">Page not found</h1>
          <p className="max-w-md text-sm text-muted-foreground">
            Nothing lives at <span className="font-medium text-card-foreground break-all">{location.pathname}</span>. It
            may have moved, or the link may be mistyped.
          </p>
          <Button asChild variant="outline">
            <Link to={homePath}>Go to my home page</Link>
          </Button>
        </div>
      </div>
    </div>
  );
};

export default NotFound;
