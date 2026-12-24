import { Construction } from "lucide-react";

/** A page that is on the menu but not built yet. It shows no data. */
export function NotBuilt({ title }: { title: string }) {
  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold text-foreground">{title}</h1>
      <div className="rounded-lg border bg-card px-6 py-16 text-center shadow-sm">
        <Construction className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden />
        <p className="mt-3 text-sm text-muted-foreground">This page is not built yet.</p>
      </div>
    </div>
  );
}
