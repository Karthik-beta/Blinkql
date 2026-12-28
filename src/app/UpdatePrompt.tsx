import { useRegisterSW } from "virtual:pwa-register/react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

/**
 * Registers the service worker (production builds only; in dev and tests the hook does nothing)
 * and offers to reload when a new version has been downloaded.
 */
export function UpdatePrompt() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW();
  const [isUpdate, setIsUpdate] = useState(false);
  // A first install that is slow to activate is also reported as waiting. An update is a worker
  // waiting behind an active one, with or without a controller (a hard reload has none).
  useEffect(() => {
    if (!needRefresh) return;
    void navigator.serviceWorker.getRegistration().then((registration) => {
      const update = Boolean(registration?.active && registration.waiting);
      setIsUpdate(update);
      // Cleared so that a later report is checked again.
      if (!update) setNeedRefresh(false);
    });
  }, [needRefresh, setNeedRefresh]);
  if (!needRefresh || !isUpdate) return null;
  return (
    <div role="status" className="flex shrink-0 items-center gap-2 text-xs">
      <p>A new version of Blinkql is ready.</p>
      <Button variant="outline" size="xs" onClick={() => void updateServiceWorker()}>
        Reload
      </Button>
      <Button variant="ghost" size="xs" onClick={() => setNeedRefresh(false)}>
        Not now
      </Button>
    </div>
  );
}
