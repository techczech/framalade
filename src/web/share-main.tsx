import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import { cloudShareSource, convexShareBackend } from "@/lib/cloud-share";
import { SharePage } from "@/pages/share-page";
import { BRAND, CLOUD_UNAVAILABLE } from "../core/brand";
import "./index.css";
import "./styles/share.css";

/**
 * Entry of the share page build (`npm run build:share`), served by Framalade Cloud at `/v/<token>`. The host fills in
 * the Convex URL in `share/index.html`; `VITE_CONVEX_URL` is for running it locally.
 */
function convexUrl(): string | undefined {
  const fromHost = document.querySelector<HTMLMetaElement>('meta[name="framalade-convex-url"]')?.content;
  if (fromHost && !fromHost.startsWith("__")) return fromHost;
  return import.meta.env.VITE_CONVEX_URL as string | undefined;
}

// The hosted page uses dark mode.
document.documentElement.dataset.theme = "dark";

const link = decodeURIComponent(window.location.pathname.match(/\/v\/([^/]+)/)?.[1] ?? "");
const url = convexUrl();
const root = createRoot(document.getElementById("root")!);

if (!BRAND.cloud || !url || !link) {
  root.render(
    <main className="fc-empty fc-center" style={{ minHeight: "100dvh", justifyContent: "center" }}>
      <div className="fc-h3">
        This link isn't <em>available</em>
      </div>
      <p>{!BRAND.cloud ? CLOUD_UNAVAILABLE : url ? "The link looks incomplete. Check that you copied all of it." : "Sharing isn't set up on this server."}</p>
    </main>,
  );
} else {
  const data = cloudShareSource(convexShareBackend(url));
  root.render(
    <StrictMode>
      <SharePage link={link} data={data} />
      <Toaster
        position="top-center"
        offset={64}
        toastOptions={{ unstyled: true, classNames: { toast: "fc-toast", title: "t", description: "d", actionButton: "fc-btn sm", icon: "ic" } }}
      />
    </StrictMode>,
  );
}
