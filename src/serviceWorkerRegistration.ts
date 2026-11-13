import { registerSW } from "virtual:pwa-register";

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
      const shouldUpdate = window.confirm(
        "A new version of Todo is available. Update now?"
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
