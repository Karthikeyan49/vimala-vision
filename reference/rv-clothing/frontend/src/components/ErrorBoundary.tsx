import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

interface ErrorBoundaryProps {
  children: ReactNode;
  /** When this changes (e.g. the pathname), a caught error is cleared — navigating away recovers. */
  resetKey?: unknown;
  /** "screen" fills the window (top level); "page" is a card inside the shell. */
  variant?: "screen" | "page";
}

interface ErrorBoundaryState {
  error: Error | null;
}

/** A deploy replaced the lazy chunk this tab was about to load. */
function isStaleChunk(error: Error): boolean {
  return (
    error.name === "ChunkLoadError" ||
    /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
      error.message,
    )
  );
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("ErrorBoundary caught an error:", error, errorInfo);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  handleReload = () => {
    window.location.reload();
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    const stale = isStaleChunk(error);
    const content = (
      <div className="flex flex-col items-center gap-3 text-center">
        <p className="text-lg font-semibold text-foreground">
          {stale ? "A new version is available" : "Something went wrong"}
        </p>
        <p className="max-w-md text-sm text-muted-foreground">
          {stale
            ? "The app was updated while this page was open. Reload to continue."
            : "This screen hit an unexpected error. Reload the page, or go back and try again."}
        </p>
        <Button variant="outline" onClick={this.handleReload}>
          Reload
        </Button>
      </div>
    );

    if (this.props.variant === "page") {
      return <div className="bg-card rounded-xl border shadow-sm px-6 py-16">{content}</div>;
    }
    return <div className="flex h-screen w-full items-center justify-center bg-background p-4">{content}</div>;
  }
}

export default ErrorBoundary;
