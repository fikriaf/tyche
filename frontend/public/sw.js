// Lets the installed app open without a connection. Balances are never kept: /api/ always goes to the server.
// shortcut: files of old builds stay until CACHE changes. Raise the number when they add up.
const CACHE = "tyche-1";

addEventListener("install", () => skipWaiting());
addEventListener("activate", (event) =>
  event.waitUntil(caches.keys().then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name))))));

addEventListener("fetch", (event) => {
  const { request } = event, { origin, pathname } = new URL(request.url);
  if (request.method !== "GET" || origin !== location.origin || pathname.startsWith("/api/")) return;
  const fresh = async () => {
    const answer = await fetch(request);
    if (answer.ok) (await caches.open(CACHE)).put(pathname, answer.clone());
    return answer;
  };
  const kept = () => caches.match(pathname);
  // The name of a built file changes with its content, so a kept one is never old.
  event.respondWith(pathname.startsWith("/assets/")
    ? kept().then((file) => file ?? fresh())
    : fresh().catch(async (error) => (await kept()) ?? Promise.reject(error)));
});
