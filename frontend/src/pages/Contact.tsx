import { Mail, Phone, Globe, Headset } from "lucide-react";
import { Panel, PageHeader } from "@/components/Panel";

/**
 * Kynetropo's own mark, served from /public.
 *
 * Served from /public rather than bundled, so swapping the file needs no
 * rebuild. Putting the client's own mark on
 * the page that says who built the software was exactly backwards.
 */
const KYNETROPO_LOGO = "/kynetropo-logo.png";

/**
 * Who to contact about the software itself.
 *
 * Distinct from Settings → Company, which holds MP TV's own details for
 * printing on quotations and invoices. These are Kynetropo's — the people who
 * built and maintain this system — so the two must not be wired together: a
 * client editing their invoice header should never change who support goes to.
 *
 * Change the constants below if Kynetropo's support details change.
 */
const SUPPORT = {
  company: "Kynetropo",
  tagline: "Solar Energy Solutions · ERP",
  email: "admin@kynetropo.com",
  phone: "7338853617",
  site: "kynetropo.com",
};

function Row({ icon: Icon, label, value, href }: {
  icon: typeof Mail; label: string; value: string; href?: string;
}) {
  return (
    <div className="flex items-start gap-3 rounded-lg border bg-muted/20 p-4">
      <span className="shrink-0 rounded-lg bg-primary/10 p-2">
        <Icon className="h-5 w-5 text-primary" />
      </span>
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        {href ? (
          // A real link: a support number you cannot tap on a phone, or an
          // address you have to retype, is a contact detail in name only.
          <a href={href} className="text-sm font-medium text-foreground hover:text-primary hover:underline break-words">
            {value}
          </a>
        ) : (
          <p className="text-sm font-medium text-foreground break-words">{value}</p>
        )}
      </div>
    </div>
  );
}

export default function Contact() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Contact & Support"
        description="Who to reach about this system."
      />

      <Panel>
        <div className="flex flex-col items-center gap-4 py-6 text-center sm:flex-row sm:text-left">
          <img
            src={KYNETROPO_LOGO}
            alt={SUPPORT.company}
            // No border or plate: the file is background-removed, so a frame
            // around it would draw a box in mid-air.
            className="h-20 w-auto max-w-[13rem] shrink-0 object-contain"
          />
          <div className="min-w-0">
            <h2 className="text-xl font-bold text-card-foreground">{SUPPORT.company}</h2>
            <p className="text-sm text-muted-foreground">{SUPPORT.tagline}</p>
            <p className="mt-2 text-sm text-foreground">
              This ERP was designed and built by {SUPPORT.company}.
            </p>
          </div>
        </div>
      </Panel>

      <Panel title="Get in touch" subtitle="For questions, changes or anything that looks wrong">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Row icon={Mail} label="Email" value={SUPPORT.email} href={`mailto:${SUPPORT.email}`} />
          <Row icon={Phone} label="Phone" value={SUPPORT.phone} href={`tel:${SUPPORT.phone}`} />
          <Row icon={Globe} label="Website" value={SUPPORT.site} href={`https://${SUPPORT.site}`} />
        </div>
        <div className="mt-4 flex items-start gap-2 rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm text-muted-foreground">
          <Headset className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <p>
            Reporting a problem? Say which page you were on and what you expected
            to happen — it is usually the difference between a fix today and a
            fix next week.
          </p>
        </div>
      </Panel>
    </div>
  );
}
