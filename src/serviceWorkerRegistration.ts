import { registerSW } from "virtual:pwa-register";
import { setUpdateReady } from "./serviceWorkerUpdateGuard";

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

  registerSW({
    onNeedRefresh() {
      setUpdateReady(true);
    },
    onNeedReload() {
      // Never discard drafts or interrupt work when a controller changes.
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
