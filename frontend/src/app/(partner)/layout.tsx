import { Suspense } from "react";
import { IdleLogout } from "@/components/auth/idle-logout";
import { RequireAuth } from "@/components/auth/require-auth";
import { HotelKeyed } from "@/components/layout/hotel-keyed";
import { PartnerSidebar } from "@/components/layout/partner-sidebar";
import { PartnerMobileTabBar } from "@/components/layout/partner-mobile-tab-bar";
import { HotelSuspendedOverlay, SubscriptionGate } from "@/components/subscription/subscription-gate";
import { ImageEditorProvider } from "@/components/media/image-editor";
import { PageTransition } from "@/components/ui/page-transition";
import { AssistantShell } from "@/components/assistant/assistant-shell";
import { PullToRefresh } from "@/components/layout/pull-to-refresh";
import { AssistantProvider } from "@/lib/assistant/use-assistant-stream";

export default function PartnerLayout({ children }: { readonly children: React.ReactNode }) {
  return (
    <RequireAuth>
      <Suspense fallback={null}>
        <AssistantProvider>
          <ImageEditorProvider>
        {/*
         * SKIP TO CONTENT — keyboard / screen-reader accessibility.
         * Hidden by default; becomes visible on :focus-within so Tab-key
         * users can skip past the sidebar navigation on every page load.
         */}
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[9999] focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-primary-foreground focus:outline-none focus:ring-2 focus:ring-ring"
        >
          Skip to main content
        </a>

        {/* Hotel-suspended overlay fires instantly via CustomEvent from api/client.ts.
            Renders on top of everything so staff can't accidentally use the app
            while the hotel is deactivated by the platform. */}
        <HotelSuspendedOverlay />

        {/* Idle auto-logout — 15 min inactivity (client 15/09, plan §7.2) */}
        <IdleLogout />

        <div className="flex h-full overflow-hidden overscroll-none">
          {/* Fixed 256px navy sidebar — always expanded (classic frame) */}
          <div className="hidden lg:block w-64 shrink-0 h-full">
            <PartnerSidebar />
          </div>

          {/* Main content + docked mobile tab bar column */}
          <div className="flex min-w-0 flex-1 min-h-0 flex-col h-full overflow-hidden">
            <div className="flex min-w-0 flex-1 min-h-0 flex-col overflow-hidden" data-slot="partner-content">
              <SubscriptionGate>
                <PullToRefresh />
                <PageTransition id="main-content" className="flex min-w-0 flex-1 min-h-0 flex-col overflow-hidden">
                  {/* Remount pages on hotel switch to reset cross-hotel form state */}
                  <HotelKeyed>
                    {children}
                    <AssistantShell />
                  </HotelKeyed>
                </PageTransition>
              </SubscriptionGate>
            </div>

            {/* Mobile bottom tab bar — docked flex row so <main> ends cleanly above it */}
            <PartnerMobileTabBar />
          </div>
        </div>
      </ImageEditorProvider>
        </AssistantProvider>
      </Suspense>
    </RequireAuth>
  );
}
