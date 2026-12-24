import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Eye, EyeOff, Info, Loader2, Lock, Monitor, Smartphone, User } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { BrandLogo } from "@/components/BrandLogo";
import { BRAND } from "@/brand";
import { homePath } from "@/lib/navigation";
import { takeSignedOutReason } from "@/lib/api/session";
import type { SignedInDevice } from "@/lib/api/auth";
import { formatDateTime } from "@/lib/format";
import { timeAgo } from "@/lib/timeAgo";

/** What the system covers, in the order the work goes. */
const STEPS = ["Fabric", "Stitching", "Stock", "Shop", "Bill", "Payment"];

const isPhone = (label: string) => /iPhone|iPad|Android/.test(label);

const Login = () => {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Past the device limit: the devices this login is on, to pick one to sign out (ADR-84). */
  const [devices, setDevices] = useState<SignedInDevice[] | null>(null);
  const [deviceLimit, setDeviceLimit] = useState(2);
  const [signingOut, setSigningOut] = useState<string | null>(null);
  // Read once: this device was signed out because the login signed in somewhere else.
  const [signedOutHere] = useState(() => takeSignedOutReason() === "signed_out_elsewhere");
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const finish = async (signOutDevice?: string) => {
    setError(null);
    const result = await login(identifier, password, signOutDevice);
    if (result.devices) {
      setDevices(result.devices);
      if (result.deviceLimit) setDeviceLimit(result.deviceLimit);
      return;
    }
    if (!result.ok || !result.user) {
      setDevices(null);
      setError(result.error ?? "Could not sign in. Please try again.");
      return;
    }

    toast.success(`Welcome, ${result.user.name}`);
    const from = (location.state as { from?: string } | null)?.from;
    navigate(from && !from.startsWith("/login") ? from : homePath(result.user.permissions), { replace: true });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    await finish();
    setSubmitting(false);
  };

  const signOutAndContinue = async (deviceId: string) => {
    setSigningOut(deviceId);
    await finish(deviceId);
    setSigningOut(null);
  };

  return (
    // Desktop: the form on the left, the picture on the right. Phones and tablets get the form alone.
    // h-dvh and its own scrolling: html and body never scroll (index.css).
    <div className="h-dvh lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
    <div className="flex h-full overflow-auto bg-gradient-to-br from-primary/10 via-background to-primary/5 p-4 lg:bg-background lg:bg-none lg:p-10">
    <div className="m-auto w-full max-w-md">
      <Card className="shadow-2xl lg:border-0 lg:bg-transparent lg:shadow-none">
        <CardHeader className="text-center space-y-4 pb-2">
          <BrandLogo className="mx-auto h-20 w-auto" />
          <div>
            <CardTitle className="text-xl font-semibold text-foreground">Sign in to {BRAND.product}</CardTitle>
            <CardDescription className="text-muted-foreground mt-1">
              Use your email address or mobile number
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="pt-4">
          {devices ? (
            <div className="space-y-4">
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                <p className="font-semibold">This login is already signed in on {deviceLimit} devices</p>
                <p className="mt-0.5">Sign out one of them to sign in on this device.</p>
              </div>
              <ul className="space-y-2">
                {devices.map((d) => (
                  <li key={d.device_id} className="flex items-center gap-3 rounded-lg border p-3">
                    {isPhone(d.label) ? (
                      <Smartphone className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    ) : (
                      <Monitor className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-foreground" title={d.label}>{d.label}</p>
                      <p className="text-xs text-muted-foreground">
                        Active {timeAgo(d.last_active_at)} · signed in {formatDateTime(d.signed_in_at)}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={signingOut !== null}
                      onClick={() => void signOutAndContinue(d.device_id)}
                    >
                      {signingOut === d.device_id ? <Loader2 className="h-4 w-4 animate-spin" /> : "Sign out"}
                    </Button>
                  </li>
                ))}
              </ul>
              {error && (
                <p role="alert" className="text-sm text-destructive text-center">
                  {error}
                </p>
              )}
              <Button type="button" variant="outline" className="w-full" disabled={signingOut !== null} onClick={() => setDevices(null)}>
                Back
              </Button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4" noValidate>
              {signedOutHere && (
                <p role="status" className="flex items-start gap-2 rounded-lg border bg-muted/50 p-3 text-sm text-foreground">
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                  This device was signed out because the same login was signed in on another device.
                </p>
              )}
              <div className="space-y-2">
                <Label htmlFor="identifier">Email or mobile number</Label>
                <div className="relative">
                <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <Input
                  id="identifier"
                  className="pl-9"
                  // Not type="email": most counter and factory staff sign in with a
                  // mobile number, which the browser's email check would refuse.
                  type="text"
                  autoComplete="username"
                  autoFocus
                  placeholder="you@example.com or 9876543210"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  required
                />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">Password</Label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                  <Input
                    id="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    placeholder="Enter your password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="pl-9 pr-10"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <Button type="submit" className="w-full" disabled={submitting || !identifier.trim() || !password}>
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" /> Signing in…
                  </>
                ) : (
                  "Sign in"
                )}
              </Button>
              {error && (
                <p role="alert" className="text-sm text-destructive text-center">
                  {error}
                </p>
              )}
            </form>
          )}
        </CardContent>
      </Card>
      <p className="mt-4 text-center text-xs text-muted-foreground">{BRAND.name} &copy; {BRAND.year}</p>
    </div>
    </div>
    <LoginPicture />
    </div>
  );
};

/** The picture side: what the system is, in one line and six small steps. */
function LoginPicture() {
  return (
    // .paper: the picture is a light one, so its side stays light in dark mode too.
    <aside className="paper hidden h-full min-h-0 flex-col overflow-hidden bg-sky-100 lg:flex">
      <div className="relative min-h-0 flex-1">
        <img src={BRAND.loginPicture} alt="" className="absolute inset-0 h-full w-full object-cover object-[50%_70%]" />
        <div aria-hidden className="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-sky-100 to-transparent" />
      </div>
      <footer className="shrink-0 p-10 pt-6 xl:px-14">
        <h2 className="max-w-lg text-3xl font-semibold leading-tight tracking-tight text-foreground xl:text-4xl">{BRAND.tagline}</h2>
        <p className="mt-3 max-w-md text-sm text-foreground/75">{BRAND.subtitle}</p>
        <ol className="mt-6 flex flex-wrap items-center gap-2 text-xs text-foreground">
          {STEPS.map((step, i) => (
            <li key={step} className="flex items-center gap-2">
              <span className="rounded-full border bg-card px-2.5 py-1">{step}</span>
              {i < STEPS.length - 1 && <span aria-hidden className="text-muted-foreground">→</span>}
            </li>
          ))}
        </ol>
      </footer>
    </aside>
  );
}

export default Login;
