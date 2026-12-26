"use client";
/**
 * Bedtime notification on/off for this phone (ADR-058). Off by default; nothing is asked until the owner taps.
 * iPhone: only works once the app is on the Home Screen and opened from there (iOS 16.4+).
 */
import { useEffect, useState } from "react";
import { deletePushSubscription, savePushSubscription, testPushSubscription } from "@/app/(app)/settings/profile/actions";

type State = "loading" | "unsupported" | "install" | "denied" | "off" | "on";
const b64 = (s: string) => {
  const p = (s + "=".repeat((4 - (s.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(p), (c) => c.charCodeAt(0));
};

/** The browser's error in words: name and message, so the owner sees what actually failed. */
const why = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));
/** Does this subscription use the server's current key? (A key change makes old subscriptions unusable.) */
function sameKey(sub: PushSubscription, key: Uint8Array): boolean {
  const k = sub.options?.applicationServerKey;
  if (!k) return true;
  const a = new Uint8Array(k);
  return a.length === key.length && a.every((v, i) => v === key[i]);
}

/**
 * "On" means the server has this phone's row, never just that the browser holds a subscription
 * (`saved` is the endpoints the server has, read by the page as the owner).
 */
export function PushToggle({ publicKey, saved = [] }: { publicKey: string | null; saved?: string[] }) {
  const [state, setState] = useState<State>("loading");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const savedKey = saved.join("\n");

  useEffect(() => {
    (async () => {
      const standalone = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
      const ios = /iPhone|iPad/.test(navigator.userAgent);
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return setState(ios && !standalone ? "install" : "unsupported");
      if (Notification.permission === "denied") return setState("denied");
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      const stored = !!sub && savedKey.split("\n").includes(sub.endpoint);
      setEndpoint(stored ? sub!.endpoint : null);
      setState(stored ? "on" : "off");
      if (sub && !stored) setMsg("This phone isn't saved on the server yet. Turn on to save it.");
    })().catch((e) => { setState("unsupported"); setMsg(`Couldn't check this device: ${why(e)}`); });
  }, [savedKey]);

  async function on() {
    if (!publicKey) return setMsg("Notifications aren't set up on the server yet (no VAPID public key).");
    setBusy(true); setMsg(null);
    let step = "asking for permission";
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") { setState(perm === "denied" ? "denied" : "off"); setMsg(perm === "denied" ? null : "Permission wasn't given. Tap Turn on and choose Allow."); return; }
      step = "registering the service worker";
      await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      const reg = await navigator.serviceWorker.ready;
      step = "subscribing with the push service";
      const key = b64(publicKey);
      let sub = await reg.pushManager.getSubscription();
      if (sub && !sameKey(sub, key)) { await sub.unsubscribe(); sub = null; }
      // Only a subscription made here is undone when the save fails: one that already existed may be the
      // endpoint the server row has, and unsubscribing it would kill the bedtime push.
      const made = !sub;
      sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
      step = "saving it on the server";
      const r = await savePushSubscription({ endpoint: j.endpoint, keys: j.keys });
      if (!r.ok) { if (made) await sub.unsubscribe().catch(() => {}); setState("off"); setMsg(r.error ?? "Couldn't save. Try again."); return; }
      setEndpoint(j.endpoint); setState("on"); setMsg("On and saved. You'll get it at wind-down on nights a bedtime commitment or test runs.");
    } catch (e) { setState("off"); setMsg(`Couldn't turn it on while ${step}: ${why(e)}`); } finally { setBusy(false); }
  }
  async function off() {
    setBusy(true); setMsg(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      const ep = sub?.endpoint ?? endpoint;
      // The server row goes first: if that fails, the phone stays subscribed and the toggle stays On, so
      // nothing points at a dead endpoint.
      if (ep) { const r = await deletePushSubscription(ep); if (!r.ok) { setMsg(r.error ?? "Couldn't remove it on the server. It's still on."); return; } }
      await sub?.unsubscribe();
      setEndpoint(null); setState("off"); setMsg("Off.");
    } catch (e) { setMsg(`Couldn't turn it off: ${why(e)}`); } finally { setBusy(false); }
  }
  async function test() {
    if (!endpoint) return;
    setBusy(true); setMsg(null);
    const r = await testPushSubscription(endpoint).catch((e) => ({ ok: false, status: undefined, error: `Couldn't send: ${why(e)}` }));
    setMsg(r.ok ? `Sent: the push service answered ${r.status ?? "OK"}. It should show in a few seconds.` : r.error ?? "Couldn't send.");
    setBusy(false);
  }

  return (
    <div className="flex flex-col gap-2 text-sm" data-push={state}>
      {state === "loading" ? <span className="text-ink-3">Checking this device…</span> : null}
      {state === "install" ? <span>Add the app to your Home Screen first: Share → Add to Home Screen, then open it from there and come back here.</span> : null}
      {state === "unsupported" ? <span className="text-ink-3">This browser can&apos;t get notifications.</span> : null}
      {state === "denied" ? <span>Notifications are blocked for this app. Allow them in the phone&apos;s Settings → Notifications, then reload.</span> : null}
      {state === "off" ? <div><button type="button" className="btn btn-primary" disabled={busy} onClick={on}>Turn on</button></div> : null}
      {state === "on" ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn" disabled={busy} onClick={test}>Send a test</button>
          <button type="button" className="btn" disabled={busy} onClick={off}>Turn off</button>
        </div>
      ) : null}
      {msg ? <span role="status" className="text-ink-2">{msg}</span> : null}
    </div>
  );
}
