import { registerSW } from "virtual:pwa-register";
import { isUpdateBlocked } from "./serviceWorkerUpdateGuard";

let registrationStarted = false;

export function register(): void {
  if (
    registrationStarted ||
    !import.meta.env.PROD ||
    !("serviceWorker" in navigator)
  ) {
    return;
  }

  registrationStarted = true;

  const updateServiceWorker = registerSW({
    onNeedRefresh() {
      if (isUpdateBlocked()) {
        window.alert(
          "A Todo update is ready, but a storage migration is in progress. Finish or cancel the migration, close other Todo tabs, then reload to update safely."
        );
        return;
      }
      const shouldUpdate = window.confirm(
        "A new version of Todo is available. Close other Todo tabs before updating to avoid stale writes. Update now?"
      );

      if (shouldUpdate) {
        updateServiceWorker(true);
      }
    },
    onOfflineReady() {
      console.info("Todo is ready to work offline.");
    },
    onRegisterError(error) {
      console.error("Service worker registration failed:", error);
    },
  });
}

export function unregister(): void {
  if (!("serviceWorker" in navigator)) {
    return;
  }

  navigator.serviceWorker.ready
    .then((registration) => registration.unregister())
    .catch((error: unknown) => console.error(error));
}
