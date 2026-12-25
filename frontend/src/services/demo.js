// The demo account is read-only (the API enforces it); pages check first and
// fire this event so visitors get a clear notice instead of an error.

export const DEMO_READ_ONLY_EVENT = "dayadapt:demo-read-only";

export function notifyDemoReadOnly() {
  window.dispatchEvent(new Event(DEMO_READ_ONLY_EVENT));
}
