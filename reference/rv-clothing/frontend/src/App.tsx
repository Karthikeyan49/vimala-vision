import "@/styles/app-shell.css";
import "@/styles/enterprise.css";
import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { createBrowserRouter, Navigate, Route, RouterProvider, Routes, useLocation } from "react-router-dom";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { Toaster } from "@/components/ui/toaster";
import { DialogHost } from "@/components/erp/DialogHost";
import { UpdateWatcher } from "@/components/UpdateWatcher";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useIsMobile } from "@/hooks/use-mobile";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { ReferenceDataProvider } from "@/contexts/ReferenceDataContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { DashboardLayout } from "@/components/DashboardLayout";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { HubTabs } from "@/components/HubTabs";
import { hubFor, HUBS } from "@/lib/hubs";
import { NoAccess } from "@/components/NoAccess";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { dashboardRoutes, phoneRoutes, printRoutes, type RouteDef } from "@/routes";
import { PhoneShell } from "@/components/mobile/PhoneShell";
import { applySkin } from "@/lib/uiSkin";
import { applyTheme } from "@/lib/theme";
import NotFound from "./pages/NotFound";

const Login = lazy(() => import("./pages/Login"));

function FullScreenLoader() {
  return (
    <div className="flex h-screen w-full items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-3">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
        <p className="text-sm text-muted-foreground">Loading…</p>
      </div>
    </div>
  );
}

/** Signed-in only. Remembers where the person was going, so sign-in returns them there. */
function RequireAuth({ children }: { children: ReactNode }) {
  const { loading, isAuthenticated } = useAuth();
  const location = useLocation();
  if (loading) return <FullScreenLoader />;
  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  }
  return <>{children}</>;
}

/**
 * Applies a route's permission. Cosmetic — the API enforces the same rule on
 * every endpoint — but it turns a page of failed requests into an honest
 * "No access" card.
 */
function RouteGuard({ route }: { route: RouteDef }) {
  const { can, homePath, permissions } = useAuth();
  if (!can(route.permission)) {
    // Someone whose home is elsewhere asking for "/" is taken home, not refused.
    if (route.path === "/" && homePath !== "/") return <Navigate to={homePath} replace />;
    return <NoAccess fullScreen={route.layout === "print"} />;
  }
  const Page = route.element;
  const hub = route.hub ? hubFor(route.hub, permissions, route.path) : null;
  // A page of a module is reached from the sidebar (ADR-19, ADR-24); only Factory Status draws tabs.
  if (!hub || HUBS[hub].pages) return <Page />;
  // A hub without `pages` draws its sibling pages as tabs above it. The page loads under the
  // tabs, so switching tab never blanks the strip.
  return (
    <div className="space-y-5">
      <HubTabs hub={hub} />
      <Suspense fallback={<PageLoadingSkeleton />}>
        <Page />
      </Suspense>
    </div>
  );
}

function DashboardRoutes() {
  const location = useLocation();
  return (
    <DashboardLayout>
      {/* Keyed on the path: an error on one screen never blanks the shell, and navigating away recovers. */}
      <ErrorBoundary variant="page" resetKey={location.pathname}>
        <Suspense fallback={<PageLoadingSkeleton />}>
          <Routes>
            {dashboardRoutes.map((route) => (
              <Route key={route.path} path={route.path} element={<RouteGuard route={route} />} />
            ))}
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
    </DashboardLayout>
  );
}

function LoginRoute() {
  const { loading, isAuthenticated, homePath } = useAuth();
  const location = useLocation();
  if (loading) return <FullScreenLoader />;
  if (isAuthenticated) {
    const from = (location.state as { from?: string } | null)?.from;
    return <Navigate to={from && !from.startsWith("/login") ? from : homePath} replace />;
  }
  return <Login />;
}

/*
 * No react-query: pages fetch with useEffect + useState, and
 * `apiFetch` carries the caching — a 60s GET cache, in-flight dedupe, targeted
 * invalidation and stale-while-revalidate for operational screens.
 */
/** The enterprise look on ERP screens, the phone look in the phone apps — kept in step with every navigation. */
function SkinSwitch() {
  const { pathname } = useLocation();
  useEffect(() => { applySkin(pathname); applyTheme(pathname); }, [pathname]);
  return null;
}

function AppShell() {
  return (
    <AuthProvider>
      <SkinSwitch />
      {/* A tab left open across a release picks up the new screens (ADR-81). */}
      <UpdateWatcher />
      <ReferenceDataProvider>
        <ScopeProvider>
        <ErrorBoundary>
          <Suspense fallback={<FullScreenLoader />}>
            <Routes>
              <Route path="/login" element={<LoginRoute />} />
              {/* Print pages render without the sidebar and header. */}
              {/* Phone apps (lib/phoneApps.ts): their own frame with bottom tabs, no sidebar. */}
              {phoneRoutes.map((route) => (
                <Route
                  key={route.path}
                  path={route.path}
                  element={
                    <RequireAuth>
                      <PhoneShell app={route.app ?? "staff"}>
                        <Suspense fallback={<PageLoadingSkeleton />}>
                          <RouteGuard route={route} />
                        </Suspense>
                      </PhoneShell>
                    </RequireAuth>
                  }
                />
              ))}
              {printRoutes.map((route) => (
                <Route
                  key={route.path}
                  path={route.path}
                  element={
                    <RequireAuth>
                      <RouteGuard route={route} />
                    </RequireAuth>
                  }
                />
              ))}
              <Route
                path="/*"
                element={
                  <RequireAuth>
                    <DashboardRoutes />
                  </RequireAuth>
                }
              />
            </Routes>
          </Suspense>
        </ErrorBoundary>
        </ScopeProvider>
      </ReferenceDataProvider>
    </AuthProvider>
  );
}

/**
 * A data router, so UnsavedChangesGuard's `useBlocker` can stop any in-app
 * navigation away from a half-filled form. One catch-all route; created at
 * module scope because a router rebuilt on render loses its history.
 */
const router = createBrowserRouter([{ path: "*", element: <AppShell /> }]);

/** Top-centre on a phone (nothing is anchored there), bottom-right on a desktop. */
function AppToaster() {
  const isMobile = useIsMobile();
  return <Sonner position={isMobile ? "top-center" : "bottom-right"} />;
}

const App = () => (
  <TooltipProvider>
    <Toaster />
    <AppToaster />
    <DialogHost />
    <RouterProvider router={router} />
  </TooltipProvider>
);

export default App;
