export function respondToRestoreCheck(event: MessageEvent<unknown>): void {
  if (event.data === "todopwa:restore-client-version:v1") event.ports[0]?.postMessage("todopwa:restore-client:v1");
}

export async function verifyRestoreClients(): Promise<void> {
  if (!import.meta.env.PROD) return;
  const controller = navigator.serviceWorker?.controller;
  const message = "Restore requires the current offline app and compatible tabs. Close older Todo tabs and reopen this page.";
  if (!controller) throw new Error(message);
  const verified = await new Promise<boolean>((resolve) => {
    const channel = new MessageChannel();
    const finish = (value: boolean) => { clearTimeout(timer); channel.port1.close(); resolve(value); };
    const timer = setTimeout(() => finish(false), 2500);
    channel.port1.onmessage = (event) => finish(event.data === true);
    try { controller.postMessage("todopwa:check-restore-clients:v1", [channel.port2]); }
    catch { finish(false); }
  });
  if (!verified) throw new Error(message);
}
