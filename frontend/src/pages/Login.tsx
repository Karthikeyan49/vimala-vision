import { useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Eye, EyeOff, Info } from "lucide-react";
import { toast } from "sonner";
import { BrandLogo } from "@/components/BrandLogo";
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
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-primary/10 via-background to-primary/5 p-4">
      <Card className="w-full max-w-md shadow-2xl">
        <CardHeader className="text-center space-y-4 pb-2">
          <Link to="/" className="mx-auto inline-flex items-center gap-2 text-2xl font-bold tracking-tight">
            {/* h-20, not h-10. These heights were set for the old Kynetropo mark, which
                was a wide horizontal lockup — capping its height still left a legible
                wordmark. The Men Power logo is near-square (361x290, mark stacked over
                type), so the same h-10 rendered it about 50px wide and the words below
                the figures turned to mush. Height is the dimension that matters for
                this shape; the max-width is still there to stop it dominating the card. */}
            <BrandLogo className="h-20 max-w-[210px]" fallbackClassName="text-2xl" />
          </Link>
          <div>
            <CardTitle className="text-xl font-semibold text-foreground">Sign in to your workspace</CardTitle>
            <CardDescription className="text-muted-foreground mt-1">
              Welcome back — enter your credentials to continue
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="pt-4">
          {notice && (
            <div className="mb-4 flex gap-2 rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm text-card-foreground">
              <Info className="h-4 w-4 shrink-0 text-primary mt-0.5" />
              <span>{notice}</span>
            </div>
          )}
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="email">Email or phone number</Label>
              <Input
                id="email"
                /* Not type="email": most MP TV operators and customers have no
                   email and sign in with their phone, and the browser's own
                   validation on type="email" silently refuses to submit a number
                   — the request never reached the server at all. */
                type="text"
                autoComplete="username"
                placeholder="you@company.com or 9876543210"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <div className="relative">
                <Input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  placeholder="Enter your password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <Button type="submit" className="w-full" disabled={loading}>
              {loading ? "Signing in..." : "Sign In"}
            </Button>
          </form>
        </CardContent>
      </Card>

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
