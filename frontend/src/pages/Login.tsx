import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Eye, EyeOff, Info, Lock, PackageSearch, Ticket, User, Users, Wallet, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { BrandLogo } from "@/components/BrandLogo";
import { BRAND } from "@/brand";
import { DeviceRows } from "@/components/SignedInDevices";
import { SIGNOUT_NOTICE_KEY } from "@/lib/api/client";
import type { DeviceLimit, SignedInDevice } from "@/types/session";

/** Read once: why this device was signed out (set by the API client on a 401). */
function takeSignOutNotice(): string | null {
  try {
    const notice = localStorage.getItem(SIGNOUT_NOTICE_KEY);
    localStorage.removeItem(SIGNOUT_NOTICE_KEY);
    return notice;
  } catch {
    return null;
  }
}

/** What the system covers, in the order the work goes. */
const STEPS = ["Connection", "Recharge", "Ticket", "Store", "Collection", "Accounts"];

/** The small cards around the name on the picture side. */
const TILES: { label: string; icon: LucideIcon; place: string }[] = [
  { label: "Recharge", icon: Wallet, place: "left-[4%] top-[6%] -rotate-3" },
  { label: "Customers", icon: Users, place: "right-[4%] top-0 rotate-3" },
  { label: "Store", icon: PackageSearch, place: "left-0 bottom-[8%] rotate-2" },
  { label: "Tickets", icon: Ticket, place: "right-0 bottom-[6%] -rotate-2" },
];

/** The left half of the sign-in page: the name, one line and six small steps. */
function LoginPicture() {
  return (
    <aside className="hidden h-full min-h-0 flex-col justify-end overflow-auto bg-gradient-to-br from-primary/20 via-primary/5 to-primary/10 p-10 lg:flex xl:p-14">
      <div aria-hidden className="relative mx-auto mb-auto mt-auto h-72 w-full max-w-xl shrink-0">
        <div className="absolute inset-x-[18%] inset-y-[18%] flex items-center justify-center rounded-3xl border bg-card/90 shadow-xl">
          <BrandLogo className="text-3xl xl:text-4xl" />
        </div>
        {TILES.map(({ label, icon: Icon, place }) => (
          <div key={label} className={`absolute flex items-center gap-3 rounded-2xl border bg-card px-4 py-3 shadow-lg ${place}`}>
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-primary text-primary-foreground"><Icon className="h-5 w-5" /></span>
            <span className="text-sm font-medium text-foreground">{label}</span>
          </div>
        ))}
      </div>
      <div className="shrink-0 pt-8">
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
      </div>
    </aside>
  );
}

const Login = () => {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [notice] = useState(takeSignOutNotice);
  const [deviceLimit, setDeviceLimit] = useState<DeviceLimit | null>(null);
  const [replacingId, setReplacingId] = useState<number | null>(null);
  const { login } = useAuth();
  const navigate = useNavigate();

  const signIn = async (signOutSessionId?: number) => {
    const result = await login(email, password, signOutSessionId);
    if (result.ok) {
      setDeviceLimit(null);
      toast.success("Welcome back!");
      navigate("/");
    } else if (result.deviceLimit) {
      // Right password, but this login is already on its limit of devices:
      // show them, and let the person pick one to sign out.
      setDeviceLimit(result.deviceLimit);
    } else {
      setDeviceLimit(null);
      // Say which of the two things went wrong. "Invalid email or password" on an
      // account that authenticated correctly sends people off resetting a password
      // that was never the problem.
      toast.error(result.error ?? "Invalid credentials");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    await signIn();
    setLoading(false);
  };

  const replaceDevice = async (device: SignedInDevice) => {
    setReplacingId(device.id);
    await signIn(device.id);
    setReplacingId(null);
  };

  return (
    // Desktop: the picture on the left, the form on the right. Phones and tablets get the form alone.
    // h-dvh with its own scrolling: html and body never scroll.
    <div className="h-dvh lg:grid lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
      <LoginPicture />
      <div className="flex h-full overflow-auto bg-card p-4 lg:p-10">
        <div className="m-auto w-full max-w-md">
          <Card className="border-0 bg-transparent shadow-none">
            <CardHeader className="space-y-4 pb-2 text-center">
              <BrandLogo className="text-3xl" />
              <div>
                <CardTitle className="text-xl font-semibold text-foreground">Sign in to {BRAND.name}</CardTitle>
                <CardDescription className="mt-1 text-muted-foreground">Use your email address or phone number.</CardDescription>
              </div>
            </CardHeader>
            <CardContent className="pt-4">
              {notice && (
                <div className="mb-4 flex gap-2 rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm text-card-foreground">
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                  <span>{notice}</span>
                </div>
              )}
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="email">Email or phone number</Label>
                  <div className="relative">
                    <User aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="email"
                      // Not type="email": staff may sign in with a phone number, which the
                      // browser's email check would refuse.
                      type="text"
                      autoComplete="username"
                      autoFocus
                      className="pl-9"
                      placeholder="Email or phone number"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="password">Password</Label>
                  <div className="relative">
                    <Lock aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="current-password"
                      className="px-9"
                      placeholder="Password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer rounded p-1 text-muted-foreground hover:text-foreground"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
                <Button type="submit" className="w-full" disabled={loading}>
                  {loading ? "Signing in…" : "Sign in"}
                </Button>
              </form>
            </CardContent>
          </Card>
          <p className="mt-4 text-center text-xs text-muted-foreground">{BRAND.name} &copy; {BRAND.year}</p>
        </div>
      </div>

      <Dialog open={deviceLimit !== null} onOpenChange={(v) => { if (!v && replacingId === null) setDeviceLimit(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Signed in on {deviceLimit?.limit ?? 2} devices already</DialogTitle>
            <DialogDescription>
              This login can be used on {deviceLimit?.limit ?? 2} devices at once. Sign one of them out to sign in here.
              That device is told why the next time it is used.
            </DialogDescription>
          </DialogHeader>
          <DeviceRows
            devices={deviceLimit?.devices ?? []}
            actionLabel="Sign out"
            busyId={replacingId}
            onAction={replaceDevice}
          />
          <p className="text-xs text-muted-foreground">
            Do not recognise a device? Sign it out, then change your password from My Profile.
          </p>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Login;
