import { ChevronRight, MapPin, RotateCcw } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { ageFrom, humanise, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { Ticket } from "@/types/mptv/tickets";

/**
 * One job, sized for a thumb.
 *
 * The customer's name leads, not the ticket number — that is how a technician
 * refers to the job on the phone, and the number is only ever needed to read
 * back to the office.
 */
export function JobCard({ ticket, live, muted, needsAccept, sentBack, reason, onClick }: {
  ticket: Ticket;
  live?: boolean;
  muted?: boolean;
  needsAccept?: boolean;
  sentBack?: boolean;
  reason?: string | null;
  onClick: () => void;
}) {
  const place = [ticket.customer_area, ticket.customer_address].filter(Boolean).join(" · ");
  const subject = ticket.subject_name ?? ticket.customer_name
    ?? (ticket.self_assigned ? "Self-assigned job" : "Customer");

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "w-full min-h-24 rounded-xl border bg-card p-4 text-left shadow-sm transition-colors active:bg-muted/40",
        live && "border-success/20 bg-success/10",
        needsAccept && "border-primary/40 bg-primary/5 ring-1 ring-primary/20",
        sentBack && "border-destructive/40 bg-destructive/5 ring-1 ring-destructive/20",
        muted && "opacity-70",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-base font-semibold text-card-foreground truncate">
            {subject}
          </p>
          <p className="mt-0.5 text-sm text-muted-foreground line-clamp-2 break-words">{ticket.title}</p>
          {place && (
            <p className="mt-1.5 flex items-start gap-1 text-xs text-muted-foreground">
              <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="line-clamp-1 min-w-0 break-all">{place}</span>
            </p>
          )}
        </div>
        <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" />
      </div>

      {sentBack && reason && (
        <p className="mt-2 rounded-lg border border-destructive/20 bg-background p-2.5 text-xs text-card-foreground break-words">
          {reason}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {sentBack && (
          <Badge className="border border-destructive/30 bg-destructive/10 text-destructive">
            <RotateCcw className="mr-1 h-3 w-3" /> Re-take photo
          </Badge>
        )}
        {needsAccept && (
          <Badge className="border border-primary/30 bg-primary/10 text-primary">
            Tap to accept
          </Badge>
        )}
        {live && (
          <Badge className="border border-success/20 bg-success/10 text-success">
            GPS on
          </Badge>
        )}
        <Badge className={cn("border capitalize", statusClass(ticket.status))}>
          {humanise(ticket.status)}
        </Badge>
        {ticket.priority !== "medium" && (
          <Badge className={cn("border capitalize", statusClass(ticket.priority))}>
            {humanise(ticket.priority)}
          </Badge>
        )}
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">
          {ticket.ticket_number} · {ageFrom(ticket.created_at)}
        </span>
      </div>
    </button>
  );
}

export default JobCard;
